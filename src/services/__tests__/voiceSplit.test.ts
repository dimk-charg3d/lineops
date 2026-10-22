/**
 * Разбиение голосовой фразы на вызовы и команда «отмена».
 * Шаблон: место1, причина1, [тревога], место2, причина2. Граница проходит по месту,
 * а не по словам причины, поэтому причины могут быть любыми, в том числе вне словаря.
 */
import { describe, it, expect } from 'vitest';
import { parseVoiceCommandOffline, resolveVoiceCommand, type VoiceAction } from '../voiceCommandParser';
import { FAULT_CATALOG } from '../../constants/faultCatalog';

const STANDS = ['STAND_2', 'STAND_7', 'STAND_16', 'STAND_51', 'STAND_104', 'STAND_115', 'STAND_133', 'E38', 'D18'];

const calls = (a: VoiceAction) =>
  a.type === 'BATCH_CREATE_TASKS' ? a.tasks : a.type === 'CREATE_TASK' ? [a] : [];
const brief = (a: VoiceAction) => calls(a).map(t => `${t.standId}:${t.priority}`);

describe('разбиение на вызовы по местам', () => {
  it('«место причина тревога место причина» без предлогов и знаков', () => {
    const a = parseVoiceCommandOffline('104 течь масла тревога 16 шасси', STANDS);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    expect(brief(a)).toEqual(['STAND_104:AOG', 'STAND_16:ROUTINE']);
    expect(calls(a).map(t => t.defectId)).toEqual(['ATA72', 'ATA32']);
  });

  it('то же со знаками препинания и тире', () => {
    expect(brief(parseVoiceCommandOffline('104 - течь масла - тревога - 16 - шасси', STANDS))).toEqual(['STAND_104:AOG', 'STAND_16:ROUTINE']);
    expect(brief(parseVoiceCommandOffline('104 течь масла, тревога, 16 шасси', STANDS))).toEqual(['STAND_104:AOG', 'STAND_16:ROUTINE']);
  });

  it('тревога стоит у того вызова, после причины которого она названа', () => {
    expect(brief(parseVoiceCommandOffline('104 течь масла 16 шасси тревога', STANDS))).toEqual(['STAND_104:ROUTINE', 'STAND_16:AOG']);
    expect(brief(parseVoiceCommandOffline('на 104 течь масла тревога на 16 шасси', STANDS))).toEqual(['STAND_104:AOG', 'STAND_16:ROUTINE']);
  });

  it('тревога у каждого вызова отдельно', () => {
    expect(brief(parseVoiceCommandOffline('104 течь масла тревога 16 шасси тревога', STANDS))).toEqual(['STAND_104:AOG', 'STAND_16:AOG']);
  });

  it('слово до первого места или «оба» относится ко всем вызовам', () => {
    expect(brief(parseVoiceCommandOffline('срочно 104 течь масла 16 шасси', STANDS))).toEqual(['STAND_104:AOG', 'STAND_16:AOG']);
    expect(brief(parseVoiceCommandOffline('104 движок и 115 колесо тревога оба', STANDS))).toEqual(['STAND_104:AOG', 'STAND_115:AOG']);
  });

  it('три и больше вызовов, буквенные стоянки', () => {
    const a = parseVoiceCommandOffline('104 течь масла, e38 пробита шина тревога, d18 отказ авионики', STANDS);
    expect(brief(a)).toEqual(['STAND_104:ROUTINE', 'E38:AOG', 'D18:ROUTINE']);
    expect(calls(a).map(t => t.defectId)).toEqual(['ATA72', 'ATA32', 'ATA34']);
  });

  it('слова причины вне словаря не мешают разбиению', () => {
    const a = parseVoiceCommandOffline('104 квантовая флуктуация гипердвигателя тревога 16 дребезг левой эмблемы 133 нечто непонятное', STANDS);
    expect(brief(a)).toEqual(['STAND_104:AOG', 'STAND_16:ROUTINE', 'STAND_133:ROUTINE']);
  });

  it('разбиение не зависит от размера словаря: любая причина из каталога даёт тот же результат', () => {
    expect(FAULT_CATALOG.length).toBeGreaterThan(50);
    for (const f of FAULT_CATALOG) {
      // фраза, на которую каталог отвечает сам, берётся из названия неисправности
      const reason = f.name.toLowerCase().replace(/\d+/g, '').replace(/[()/,:;.-]/g, ' ');
      const a = parseVoiceCommandOffline(`104 ${reason} тревога 16 ${reason}`, STANDS);
      expect(brief(a), f.name).toEqual(['STAND_104:AOG', 'STAND_16:ROUTINE']);
    }
  });

  it('номер агрегата и величина в причине не становятся местом', () => {
    expect(brief(parseVoiceCommandOffline('на 104 отказ двигателя 2', STANDS))).toEqual(['STAND_104:ROUTINE']);
    expect(brief(parseVoiceCommandOffline('104 давление в шине 16 бар, 133 течь масла', STANDS))).toEqual(['STAND_104:ROUTINE', 'STAND_133:ROUTINE']);
    expect(brief(parseVoiceCommandOffline('104 вибрация 51 процент 133 шасси', STANDS))).toEqual(['STAND_104:ROUTINE', 'STAND_133:ROUTINE']);
  });

  it('один вызов не разваливается', () => {
    expect(parseVoiceCommandOffline('104 течь масла', STANDS).type).toBe('CREATE_TASK');
    expect(parseVoiceCommandOffline('на 104 течь масла тревога', STANDS).type).toBe('CREATE_TASK');
  });

  it('состав бригады остаётся у своего вызова', () => {
    const a = parseVoiceCommandOffline('104 течь масла 4 Б1 и 2 А, 16 шасси', STANDS);
    const t = calls(a);
    expect(t.map(x => x.standId)).toEqual(['STAND_104', 'STAND_16']);
    expect(t[0].crew).toEqual([{ categoryCode: 'B1', count: 4 }, { categoryCode: 'A', count: 2 }]);
    expect(t[1].crew).toBeUndefined();
  });
});

describe('отмена вызова', () => {
  const standsOf = (s: string) => {
    const a = parseVoiceCommandOffline(s, STANDS);
    return a.type === 'CANCEL_TASKS' ? a.standIds : a.type;
  };

  it('«отмена» и номер стоянки', () => {
    expect(standsOf('отмена 104')).toEqual(['STAND_104']);
    expect(standsOf('Отмена вызова на 104')).toEqual(['STAND_104']);
    expect(standsOf('отмени вызов на стоянке 16')).toEqual(['STAND_16']);
    expect(standsOf('отбой на 133')).toEqual(['STAND_133']);
  });

  it('несколько стоянок сразу', () => {
    expect(standsOf('отмена 104 и 16')).toEqual(['STAND_104', 'STAND_16']);
    expect(standsOf('отмена на 104 и на 115')).toEqual(['STAND_104', 'STAND_115']);
  });

  it('номер словами', () => {
    expect(standsOf('отмена сто четыре')).toEqual(['STAND_104']);
    expect(standsOf('отмена вызова на сто пятнадцатой')).toEqual(['STAND_115']);
  });

  it('без стоянки и без недавнего вызова это не команда', () => {
    const a = parseVoiceCommandOffline('отмена', STANDS);
    expect(a.type).toBe('UNKNOWN');
    if (a.type === 'UNKNOWN') expect(a.reason).toContain('нет недавнего вызова');
  });

  it('«отмена» с посторонним словом подсказывает формат', () => {
    const a = parseVoiceCommandOffline('отмена полёта эвакуация', STANDS);
    expect(a.type).toBe('UNKNOWN');
    if (a.type === 'UNKNOWN') expect(a.reason).toContain('отмена 104');
  });

  it('«отмена» внутри причины вызова не снимает вызовы', () => {
    expect(parseVoiceCommandOffline('на 104 отмена вылета течь масла', STANDS).type).toBe('CREATE_TASK');
  });

  it('искажённая стоянка заменяется единственной похожей', () => {
    expect(standsOf('отмена e28')).toEqual(['E38']);
  });
});

describe('resolveVoiceCommand без сети', () => {
  it('работает синхронно и без внешних вызовов', () => {
    const a = resolveVoiceCommand('104 течь масла тревога 16 шасси', STANDS);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    const b = resolveVoiceCommand('что-то про 105', STANDS, ['отмена 104']);
    expect(['CREATE_TASK', 'CANCEL_TASKS']).toContain(b.type);
  });
});
