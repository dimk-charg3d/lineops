/**
 * Корпус голосовых фраз для замера точности разбора команд диспетчера.
 * Фразы написаны так, как их выдаёт Web Speech API на перроне: числа словами, порядковые,
 * «а ок» вместо AOG, слитные и раздельные буквы, сленг и разный порядок слов.
 * Что должно получиться, задано командой по смыслу фразы, а не подогнано под парсер.
 */
import type { VoiceAction } from '../voiceCommandParser';

export const CORPUS_STANDS = ['STAND_2', 'STAND_7', 'STAND_16', 'STAND_51', 'STAND_101', 'STAND_104', 'STAND_105', 'STAND_114', 'STAND_115', 'STAND_133'];

export interface Expect {
  type: VoiceAction['type'];
  /** Стоянки в порядке следования */
  stands?: string[];
  priority?: 'AOG' | 'URGENT' | 'ROUTINE';
  /** Глава ATA неисправности */
  defect?: string;
  crewCount?: number;
  crew?: Array<{ categoryCode: 'B1' | 'B2' | 'A'; count: number }>;
  mode?: string;
  paused?: boolean;
  scenarioId?: string;
}

export interface Phrase {
  say: string;
  /** Остальные гипотезы распознавания */
  alts?: string[];
  expect: Expect;
  group: string;
}

const call = (stand: string, extra: Partial<Expect> = {}): Expect => ({ type: 'CREATE_TASK', stands: [`STAND_${stand}`], ...extra });
const batch = (stands: string[], extra: Partial<Expect> = {}): Expect => ({ type: 'BATCH_CREATE_TASKS', stands: stands.map(s => `STAND_${s}`), ...extra });

export const CORPUS: Phrase[] = [
  // ---- простые вызовы: порядок слов, глаголы, предлоги
  { group: 'вызов', say: 'вызов на 104 двигатель', expect: call('104', { defect: 'ATA72' }) },
  { group: 'вызов', say: 'на стоянке 115 шасси', expect: call('115', { defect: 'ATA32' }) },
  { group: 'вызов', say: 'двигатель на 133', expect: call('133', { defect: 'ATA72' }) },
  { group: 'вызов', say: 'стоянка 16 отказ авионики', expect: call('16', { defect: 'ATA34' }) },
  { group: 'вызов', say: 'отправь бригаду на 51 по генератору', expect: call('51', { defect: 'ATA24' }) },
  { group: 'вызов', say: 'борт 105 не запускается ВСУ', expect: call('105', { defect: 'ATA49' }) },
  { group: 'вызов', say: 'нужен осмотр на 101, колёса', expect: call('101', { defect: 'ATA32' }) },
  { group: 'вызов', say: 'создай вызов на стоянку 2 давление в шинах', expect: call('2', { defect: 'ATA32' }) },
  { group: 'вызов', say: 'на 7 пробита шина', expect: call('7', { defect: 'ATA32' }) },
  { group: 'вызов', say: 'на 114 шина питания переменного тока', expect: call('114', { defect: 'ATA24' }) },
  { group: 'вызов', say: 'на 104 погас экран в кабине', expect: call('104', { defect: 'ATA34' }) },
  { group: 'вызов', say: 'проверь TCAS на 115', expect: call('115', { defect: 'ATA34' }) },

  // ---- числа словами и порядковые
  { group: 'числа', say: 'вызов на сто четыре двигатель', expect: call('104', { defect: 'ATA72' }) },
  { group: 'числа', say: 'сто пятнадцатая стоянка шасси', expect: call('115', { defect: 'ATA32' }) },
  { group: 'числа', say: 'на седьмую двигатель', expect: call('7', { defect: 'ATA72' }) },
  { group: 'числа', say: 'сто тридцать третья авионика', expect: call('133', { defect: 'ATA34' }) },
  { group: 'числа', say: 'на шестнадцатой стоянке течь масла', expect: call('16', { defect: 'ATA72' }) },
  { group: 'числа', say: 'пятьдесят первая ВСУ', expect: call('51', { defect: 'ATA49' }) },
  { group: 'числа', say: 'вторая стоянка колесо', expect: call('2', { defect: 'ATA32' }) },
  { group: 'числа', say: 'сто один двигатель', expect: call('101', { defect: 'ATA72' }) },

  // ---- приоритет: «срочно» и «тревога» значат AOG
  { group: 'приоритет', say: 'срочно на 104 двигатель', expect: call('104', { priority: 'AOG', defect: 'ATA72' }) },
  { group: 'приоритет', say: 'срочный вызов на 115 шасси', expect: call('115', { priority: 'AOG', defect: 'ATA32' }) },
  { group: 'приоритет', say: 'тревога на 133', expect: call('133', { priority: 'AOG' }) },
  { group: 'приоритет', say: 'экстренно на 16 двигатель', expect: call('16', { priority: 'AOG', defect: 'ATA72' }) },
  { group: 'приоритет', say: 'вызов на 51 аог', expect: call('51', { priority: 'AOG' }) },
  { group: 'приоритет', say: 'а ок на 105 шасси', expect: call('105', { priority: 'AOG', defect: 'ATA32' }) },
  { group: 'приоритет', say: 'ауг на 7 двигатель', expect: call('7', { priority: 'AOG', defect: 'ATA72' }) },
  { group: 'приоритет', say: 'критическая неисправность на 2', expect: call('2', { priority: 'AOG' }) },
  { group: 'приоритет', say: 'плановый осмотр на 101', expect: call('101', { priority: 'ROUTINE' }) },
  { group: 'приоритет', say: 'вызов на 114 генератор без спешки', expect: call('114', { priority: 'ROUTINE', defect: 'ATA24' }) },
  { group: 'приоритет', say: 'быстрее на 104 колесо', expect: call('104', { priority: 'URGENT', defect: 'ATA32' }) },

  // ---- состав бригады
  { group: 'состав', say: 'пять человек на 114 двигатель', expect: call('114', { crewCount: 5, defect: 'ATA72' }) },
  { group: 'состав', say: 'отправь на 104 трёх специалистов', expect: call('104', { crewCount: 3 }) },
  { group: 'состав', say: '4 Б1 и 2 А на 133', expect: call('133', { crew: [{ categoryCode: 'B1', count: 4 }, { categoryCode: 'A', count: 2 }] }) },
  { group: 'состав', say: 'на 115 два б2 и один а', expect: call('115', { crew: [{ categoryCode: 'B2', count: 2 }, { categoryCode: 'A', count: 1 }] }) },
  { group: 'состав', say: 'две команды по три человека на 16', expect: call('16', { crewCount: 6 }) },
  { group: 'состав', say: 'на 51 усиленная бригада четыре человека', expect: call('51', { crewCount: 4 }) },

  // ---- пакеты: перечисление, разные дефекты
  { group: 'пакет', say: 'на 104 двигатель, на 16 шасси', expect: batch(['104', '16'], { }) },
  { group: 'пакет', say: 'вызовы на стоянки 101, 102 и 103', expect: { type: 'BATCH_CREATE_TASKS' } },
  { group: 'пакет', say: 'на 105 и на 114 плановый осмотр', expect: batch(['105', '114'], { priority: 'ROUTINE' }) },
  { group: 'пакет', say: 'срочно на 7 двигатель и на 51 авионика', expect: batch(['7', '51'], { priority: 'AOG' }) },
  { group: 'пакет', say: 'три человека на 104 и на 115', expect: batch(['104', '115'], { crewCount: 3 }) },
  { group: 'пакет', say: 'на сто четыре двигатель потом на сто пятнадцать шасси', expect: batch(['104', '115']) },
  // ---- шаблон «место причина [тревога] место причина» и отмена
  { group: 'шаблон', say: '104 течь масла тревога 16 шасси', expect: batch(['104', '16'], { }) },
  { group: 'шаблон', say: 'сто четыре двигатель шестнадцать шасси тревога', expect: batch(['104', '16']) },
  { group: 'шаблон', say: '104 течь масла, 115 пробита шина, 133 отказ авионики', expect: batch(['104', '115', '133']) },
  { group: 'шаблон', say: 'на 104 давление в шине 16 бар, на 133 течь масла', expect: batch(['104', '133']) },
  { group: 'шаблон', say: 'отмена 104', expect: { type: 'CANCEL_TASKS', stands: ['STAND_104'] } },
  { group: 'шаблон', say: 'отмена вызова на сто пятнадцатой', expect: { type: 'CANCEL_TASKS', stands: ['STAND_115'] } },
  { group: 'шаблон', say: 'отмени заявку на 104 и на 16', expect: { type: 'CANCEL_TASKS', stands: ['STAND_104', 'STAND_16'] } },

  // ---- переход в AOG существующего вызова
  { group: 'AOG', say: 'борт на 105 объявляю AOG', expect: { type: 'PROMOTE_AOG' } },
  { group: 'AOG', say: 'переведи 114 в аог', expect: { type: 'PROMOTE_AOG' } },
  { group: 'AOG', say: 'статус AOG на 133', expect: { type: 'PROMOTE_AOG' } },

  // ---- погода
  { group: 'погода', say: 'включи снегопад', expect: { type: 'SET_WEATHER', mode: 'BLIZZARD' } },
  { group: 'погода', say: 'метель', expect: { type: 'SET_WEATHER', mode: 'BLIZZARD' } },
  { group: 'погода', say: 'начался дождь', expect: { type: 'SET_WEATHER', mode: 'RAIN' } },
  { group: 'погода', say: 'ливень над перроном', expect: { type: 'SET_WEATHER', mode: 'RAIN' } },
  { group: 'погода', say: 'погода ясно', expect: { type: 'SET_WEATHER', mode: 'CLEAR' } },
  { group: 'погода', say: 'на полосе гололёд', expect: { type: 'SET_WEATHER', mode: 'ICE' } },
  { group: 'погода', say: 'лёд на рулёжках', expect: { type: 'SET_WEATHER', mode: 'ICE' } },
  { group: 'погода', say: 'густой туман видимость плохая', expect: { type: 'SET_WEATHER', mode: 'FOG' } },

  // ---- пауза и сценарии
  { group: 'управление', say: 'пауза', expect: { type: 'TOGGLE_PAUSE', paused: true } },
  { group: 'управление', say: 'стоп', expect: { type: 'TOGGLE_PAUSE', paused: true } },
  { group: 'управление', say: 'продолжить', expect: { type: 'TOGGLE_PAUSE', paused: false } },
  { group: 'управление', say: 'поехали', expect: { type: 'TOGGLE_PAUSE', paused: false } },
  { group: 'управление', say: 'сценарий перехват аог', expect: { type: 'RUN_SCENARIO', scenarioId: 'aog' } },
  { group: 'управление', say: 'запусти сценарий снегопад', expect: { type: 'RUN_SCENARIO', scenarioId: 'snow' } },
  { group: 'управление', say: 'сценарий мало людей', expect: { type: 'RUN_SCENARIO', scenarioId: 'deficit' } },
  { group: 'управление', say: 'сброс смены', expect: { type: 'RUN_SCENARIO', scenarioId: 'reset' } },

  // ---- ловушки: слова погоды внутри обычных слов не должны менять намерение
  { group: 'ловушки', say: 'последний вызов на 104 двигатель', expect: call('104', { defect: 'ATA72' }) },
  { group: 'ловушки', say: 'на 115 следует проверить шасси', expect: call('115', { defect: 'ATA32' }) },
  { group: 'ловушки', say: 'чистовой осмотр на 105', expect: call('105') },
  { group: 'ловушки', say: 'вызов на 133, на стоянке снег, двигатель', expect: call('133', { defect: 'ATA72' }) },
  { group: 'ловушки', say: 'остановить ремонт нельзя срочно на 16 шасси', expect: call('16', { priority: 'AOG', defect: 'ATA32' }) },

  // ---- живая речь: сленг, лишние слова, нестандартный порядок
  { group: 'живая речь', say: 'слушай, на сто четвёртой двигатель трещит, срочняк', expect: call('104', { defect: 'ATA72', priority: 'AOG' }) },
  { group: 'живая речь', say: 'гони бригаду на 16, там тормоза', expect: call('16', { defect: 'ATA32' }) },
  { group: 'живая речь', say: 'дуй на сто пятнадцатую, шасси не убирается', expect: call('115', { defect: 'ATA32' }) },
  { group: 'живая речь', say: 'у борта на 133 проблема с гидравликой', expect: call('133', { defect: 'ATA32' }) },
  { group: 'живая речь', say: 'на седьмой стоянке самолёт стоит, ВСУ не запускается', expect: call('7', { defect: 'ATA49' }) },
  { group: 'живая речь', say: 'пожалуйста, вызов на пятьдесят первую, авионика глючит', expect: call('51', { defect: 'ATA34' }) },
  { group: 'живая речь', say: 'так, на 105 горит лампа генератора, тревога', expect: call('105', { defect: 'ATA24', priority: 'AOG' }) },
  { group: 'живая речь', say: 'на стоянке номер 101 радио не работает', expect: call('101', { defect: 'ATA34' }) },
  { group: 'живая речь', say: 'отправьте двоих на 2, двигатель', expect: call('2', { crewCount: 2, defect: 'ATA72' }) },
  { group: 'живая речь', say: 'срочно, ауг, сто четырнадцатая, реверс не закрывается', expect: call('114', { priority: 'AOG', defect: 'ATA72' }) },
  { group: 'живая речь', say: 'на 104 движок и на 115 колесо срочно оба', expect: batch(['104', '115'], { priority: 'AOG' }) },
  { group: 'живая речь', say: 'давай снегопад', expect: { type: 'SET_WEATHER', mode: 'BLIZZARD' } },
  { group: 'живая речь', say: 'замри', expect: { type: 'TOGGLE_PAUSE', paused: true } },
  { group: 'живая речь', say: 'возобнови смену', expect: { type: 'TOGGLE_PAUSE', paused: false } },

  // ---- искажения распознавания: номер услышан неверно, спасает ближайшая стоянка или вторая гипотеза
  { group: 'искажения', say: 'вызов на 233 двигатель', expect: call('133', { defect: 'ATA72' }) },
  { group: 'искажения', say: 'вызов на 108 двигатель', alts: ['вызов на 105 двигатель'], expect: call('105', { defect: 'ATA72' }) },
  { group: 'искажения', say: 'на 55 шасси', alts: ['на 51 шасси'], expect: call('51', { defect: 'ATA32' }) },
  { group: 'искажения', say: 'срочно на 46 двигатель', expect: call('16', { priority: 'AOG', defect: 'ATA72' }) },
  { group: 'искажения', say: 'на сто восемнадцатой авионика', alts: ['на сто пятнадцатой авионика'], expect: call('115', { defect: 'ATA34' }) },
  { group: 'искажения', say: 'движок на 104', expect: call('104', { defect: 'ATA72' }) },
  { group: 'искажения', say: 'мотор на 7 течёт масло', expect: call('7', { defect: 'ATA72' }) },
];
