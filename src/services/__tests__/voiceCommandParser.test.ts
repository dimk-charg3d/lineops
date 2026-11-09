import { describe, it, expect } from 'vitest';
import { parseVoiceCommandOffline, extractStandId, extractDefectId, findStand, standMatches, numberWordsToDigits, suggestStands, pickBestTranscript } from '../voiceCommandParser';

describe('Voice Command Parser', () => {
  const SVO_STANDS = ['101', '102', '103', '104', '105', '114', 'D24', 'B12'];

  it('извлекает номера стоянок цифрами и словами', () => {
    expect(extractStandId('вызов на стоянку 114', SVO_STANDS)).toBe('114');
    expect(extractStandId('борт на сто пять', SVO_STANDS)).toBe('105');
    expect(extractStandId('стоянка d24 авария', SVO_STANDS)).toBe('D24');
    expect(extractStandId('проверь борт 102', SVO_STANDS)).toBe('102');
  });

  it('определяет дефекты по авиационным ключевым словам', () => {
    expect(extractDefectId('течь масла двигателя').defectId).toBe('ATA72');
    expect(extractDefectId('отказ вспомогательной силовой установки ВСУ').defectId).toBe('ATA49');
    expect(extractDefectId('давление в шинах шасси стойки').defectId).toBe('ATA32');
    expect(extractDefectId('сбой навигации дисплея авионики').defectId).toBe('ATA34');
    expect(extractDefectId('проблема с генератором и питанием сети').defectId).toBe('ATA24');
  });

  it('распознает срочный вызов и AOG', () => {
    const resAog = parseVoiceCommandOffline('Срочный вызов на стоянку 114 тревога AOG отказ двигателя', SVO_STANDS);
    expect(resAog.type).toBe('CREATE_TASK');
    if (resAog.type === 'CREATE_TASK') {
      expect(resAog.standId).toBe('114');
      expect(resAog.priority).toBe('AOG');
      expect(resAog.defectId).toBe('ATA72');
    }

    const resRoutine = parseVoiceCommandOffline('Плановый осмотр борта на стоянке 103 шасси', SVO_STANDS);
    expect(resRoutine.type).toBe('CREATE_TASK');
    if (resRoutine.type === 'CREATE_TASK') {
      expect(resRoutine.standId).toBe('103');
      expect(resRoutine.priority).toBe('ROUTINE');
      expect(resRoutine.defectId).toBe('ATA32');
    }
  });

  it('распознает команды погоды (все 5 режимов)', () => {
    const snow = parseVoiceCommandOffline('Включи метель');
    expect(snow.type).toBe('SET_WEATHER');
    if (snow.type === 'SET_WEATHER') expect(snow.mode).toBe('BLIZZARD');

    const rain = parseVoiceCommandOffline('Погода дождь');
    expect(rain.type).toBe('SET_WEATHER');
    if (rain.type === 'SET_WEATHER') expect(rain.mode).toBe('RAIN');

    const clear = parseVoiceCommandOffline('Погода ясно');
    expect(clear.type).toBe('SET_WEATHER');
    if (clear.type === 'SET_WEATHER') expect(clear.mode).toBe('CLEAR');

    const ice = parseVoiceCommandOffline('Внимание, гололед и обледенение полосы');
    expect(ice.type).toBe('SET_WEATHER');
    if (ice.type === 'SET_WEATHER') expect(ice.mode).toBe('ICE');

    const fog = parseVoiceCommandOffline('Погода туман, плохая видимость');
    expect(fog.type).toBe('SET_WEATHER');
    if (fog.type === 'SET_WEATHER') expect(fog.mode).toBe('FOG');
  });

  it('распознает стоянки новой карты Шереметьево (1-3 цифры: STAND_7, STAND_16, STAND_104, STAND_133)', () => {
    const SVO_ACTUAL = ['STAND_7', 'STAND_16', 'STAND_104', 'STAND_115', 'STAND_133', 'STAND_51', 'STAND_2'];
    expect(extractStandId('срочно на стоянку 7', SVO_ACTUAL)).toBe('STAND_7');
    expect(extractStandId('борт на седьмой стоянке', SVO_ACTUAL)).toBe('STAND_7');
    expect(extractStandId('вызов на 104 двигатель', SVO_ACTUAL)).toBe('STAND_104');
    expect(extractStandId('терминал б 104', SVO_ACTUAL)).toBe('STAND_104');
    expect(extractStandId('проверь борт на 133', SVO_ACTUAL)).toBe('STAND_133');
    expect(extractStandId('стоянка 16 шасси', SVO_ACTUAL)).toBe('STAND_16');
  });

  it('распознает паузу и запуск симуляции', () => {
    const p = parseVoiceCommandOffline('пауза');
    expect(p.type).toBe('TOGGLE_PAUSE');
    if (p.type === 'TOGGLE_PAUSE') expect(p.paused).toBe(true);

    const play = parseVoiceCommandOffline('продолжить симуляцию');
    expect(play.type).toBe('TOGGLE_PAUSE');
    if (play.type === 'TOGGLE_PAUSE') expect(play.paused).toBe(false);
  });

  it('распознает быстрый запуск сценариев', () => {
    const s = parseVoiceCommandOffline('Запусти сценарий дефицит');
    expect(s.type).toBe('RUN_SCENARIO');
    if (s.type === 'RUN_SCENARIO') expect(s.scenarioId).toBe('deficit');

    for (const phrase of ['Запусти сценарий несколько AOG сразу', 'запусти сценарий волна аог']) {
      const wave = parseVoiceCommandOffline(phrase);
      expect(wave.type).toBe('RUN_SCENARIO');
      if (wave.type === 'RUN_SCENARIO') expect(wave.scenarioId).toBe('aogWave');
    }

    // Погода — не сценарий: «сценарий снегопад» включает погоду
    const snow = parseVoiceCommandOffline('Запусти сценарий снегопад');
    expect(snow.type).toBe('SET_WEATHER');

    const reset = parseVoiceCommandOffline('Сброс смены');
    expect(reset.type).toBe('RUN_SCENARIO');
    if (reset.type === 'RUN_SCENARIO') expect(reset.scenarioId).toBe('reset');
  });
});

describe('Voice Command Parser: несколько стоянок и состав бригады (офлайн)', () => {
  const known = ['STAND_105', 'STAND_114', 'STAND_101', 'STAND_102', 'STAND_103'];

  it('пакетный вызов на две стоянки с разными дефектами', () => {
    const a = parseVoiceCommandOffline('создай вызовы на 105 двигатель и на 114 шасси', known);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    if (a.type === 'BATCH_CREATE_TASKS') {
      expect(a.tasks.map(t => [t.standId, t.defectId])).toEqual([['STAND_105', 'ATA72'], ['STAND_114', 'ATA32']]);
    }
  });

  it('перечисление стоянок: «стоянки 101, 102 и 103»', () => {
    const a = parseVoiceCommandOffline('плановый осмотр на стоянки 101, 102 и 103 шасси', known);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    if (a.type === 'BATCH_CREATE_TASKS') {
      expect(a.tasks.map(t => t.standId)).toEqual(['STAND_101', 'STAND_102', 'STAND_103']);
      expect(a.tasks.every(t => t.defectId === 'ATA32' && t.priority === 'ROUTINE')).toBe(true);
    }
  });

  it('своё число людей у каждой стоянки и общее до перечисления', () => {
    const a = parseVoiceCommandOffline('вызов на 105 двух человек и на 114 четыре человека', known);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    if (a.type === 'BATCH_CREATE_TASKS') expect(a.tasks.map(t => t.crewCount)).toEqual([2, 4]);

    const b = parseVoiceCommandOffline('отправь 3 человека на 105 и 114', known);
    expect(b.type).toBe('BATCH_CREATE_TASKS');
    if (b.type === 'BATCH_CREATE_TASKS') expect(b.tasks.map(t => t.crewCount)).toEqual([3, 3]);
  });

  it('несколько человек на одну стоянку: число не принимается за номер стоянки', () => {
    const a = parseVoiceCommandOffline('срочно отправь 5 человек на 114', known);
    expect(a.type).toBe('CREATE_TASK');
    if (a.type === 'CREATE_TASK') {
      expect(a.standId).toBe('STAND_114');
      expect(a.crewCount).toBe(5);
    }
  });

  it('бригады: «две команды», «две команды по 3 человека»', () => {
    const a = parseVoiceCommandOffline('вызов на 114 две команды', known);
    if (a.type === 'CREATE_TASK') expect(a.teamsCount).toBe(2); else throw new Error(a.type);
    const b = parseVoiceCommandOffline('вызов на 114 две команды по 3 человека', known);
    if (b.type === 'CREATE_TASK') expect(b.crewCount).toBe(6); else throw new Error(b.type);
  });
});

describe('Voice Command Parser: реальные метки стоянок (St-101, B12, D24)', () => {
  const labels = ['B10', 'B12', 'D24', 'St-101', 'St-102', 'St-105'];
  const stands = labels.map(l => ({ id: l.startsWith('St-') ? `STAND_${l.slice(3)}` : `STAND_${l}`, label: l }));
  const resolve = (id: string) => stands.find(s => standMatches(id, s))?.label;

  it('пакет на цифровые и буквенные стоянки приходит с разрешимыми номерами', () => {
    const a = parseVoiceCommandOffline('срочный вызов на 101 двигатель и на бэ 12 шасси, на д 24 два человека', labels);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    if (a.type === 'BATCH_CREATE_TASKS') {
      expect(a.tasks.map(t => resolve(t.standId))).toEqual(['St-101', 'B12', 'D24']);
      expect(a.tasks.map(t => t.crewCount)).toEqual([undefined, undefined, 2]);
    }
  });

  it('«стоянки 101, 102 и 105 по три человека»', () => {
    const a = parseVoiceCommandOffline('вызов на стоянки 101, 102 и 105 по три человека', labels);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    if (a.type === 'BATCH_CREATE_TASKS') expect(a.tasks.map(t => resolve(t.standId))).toEqual(['St-101', 'St-102', 'St-105']);
  });

  it('standMatches: id, метка и номер без префикса', () => {
    expect(standMatches('101', { id: 'STAND_101', label: 'St-101' })).toBe(true);
    expect(standMatches('b12', { id: 'STAND_B12', label: 'B12' })).toBe(true);
    expect(standMatches('102', { id: 'STAND_101', label: 'St-101' })).toBe(false);
  });
});

describe('Voice Command Parser: фразы начальника смены', () => {
  const labels = ['B10', 'B12', 'D18', 'D24', 'E38', 'St-101', 'St-105'];

  it('«на е38 движок, на д18 шасси» — две команды', () => {
    const a = parseVoiceCommandOffline('на е38 движок, на д18 шасси', labels);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    if (a.type === 'BATCH_CREATE_TASKS') {
      expect(a.tasks.map(t => [t.standId, t.defectId])).toEqual([['E38', 'ATA72'], ['D18', 'ATA32']]);
    }
  });

  it('две разные причины на одной стоянке — два независимых вызова', () => {
    const a = parseVoiceCommandOffline('е38 течь масла и е38 шасси', labels);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    if (a.type === 'BATCH_CREATE_TASKS') {
      expect(a.tasks.map(t => t.standId)).toEqual(['E38', 'E38']);
      expect(a.tasks.map(t => t.defectId)).toEqual(['ATA72', 'ATA32']);
    }
    // та же причина, названная дважды, остаётся одним вызовом
    expect(parseVoiceCommandOffline('е38 течь масла и е38 течь масла', labels).type).toBe('CREATE_TASK');
  });

  it('«4 Б1 на е38 и 2 А на е38» — один кастомный вызов из 6 человек', () => {
    for (const phrase of ['4 Б1 на е38 и 2 А на е38', 'четыре б один на е 38 и две а на е 38', '4 B1 на E38 и 2 A на E38']) {
      const a = parseVoiceCommandOffline(phrase, labels);
      expect(a.type, phrase).toBe('CREATE_TASK');
      if (a.type === 'CREATE_TASK') {
        expect(a.standId).toBe('E38');
        expect(a.crew, phrase).toEqual([{ categoryCode: 'B1', count: 4 }, { categoryCode: 'A', count: 2 }]);
      }
    }
  });

  it('состав на несколько стоянок: «на d18 3 Б2, на е38 1 Б1 и 2 А»', () => {
    const a = parseVoiceCommandOffline('на д18 3 б2, на е38 1 б1 и 2 а', labels);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    if (a.type === 'BATCH_CREATE_TASKS') {
      expect(a.tasks.map(t => t.crew)).toEqual([
        [{ categoryCode: 'B2', count: 3 }],
        [{ categoryCode: 'B1', count: 1 }, { categoryCode: 'A', count: 2 }]
      ]);
    }
  });
});

describe('Voice Command Parser: числа словами, нечёткие стоянки, выбор гипотезы', () => {
  const labels = ['B10', 'B12', 'D18', 'D24', 'E38', 'St-101', 'St-102', 'St-105'];

  it('числа словами → цифры', () => {
    expect(numberWordsToDigits('сто четырнадцатая')).toBe('114');
    expect(numberWordsToDigits('двадцать четыре и три')).toBe('24 и 3');
    expect(numberWordsToDigits('сто один, сто пять')).toBe('101, 105');
    expect(numberWordsToDigits('пятая другой стой')).toBe('5 другой стой');
  });

  it('стоянки словами и буквами по слуху: «бэ двенадцать», «сто пятая», «дэ двадцать четыре»', () => {
    const a = parseVoiceCommandOffline('вызов на бэ двенадцать шасси и на дэ двадцать четыре двигатель', labels);
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    if (a.type === 'BATCH_CREATE_TASKS') expect(a.tasks.map(t => t.standId)).toEqual(['B12', 'D24']);

    const b = parseVoiceCommandOffline('срочно на сто пятую двигатель', labels);
    if (b.type === 'CREATE_TASK') expect(b.standId).toBe('St-105'); else throw new Error(b.type);
  });

  it('несуществующая E28 исправляется на единственную похожую E38 и это видно в поправках', () => {
    const a = parseVoiceCommandOffline('на е28 движок', labels);
    expect(a.type).toBe('CREATE_TASK');
    if (a.type === 'CREATE_TASK') {
      expect(a.standId).toBe('E38');
      expect(a.corrections).toEqual([{ heard: 'E28', standId: 'E38' }]);
    }
  });

  it('неоднозначный номер не угадывается: «100» подходит к 101, 102 и 105', () => {
    const a = parseVoiceCommandOffline('на 100 движок', labels);
    expect(a.type).toBe('CREATE_TASK');
    if (a.type === 'CREATE_TASK') {
      expect(a.standId).toBe('100');
      expect(a.corrections).toBeUndefined();
    }
    expect(suggestStands('100', labels, 1)).toEqual(['St-101', 'St-102', 'St-105']);
  });

  it('из нескольких гипотез выбирается та, где стоянка существует', () => {
    expect(pickBestTranscript(['вызов на е 99 двигатель', 'вызов на е 38 двигатель'], labels)).toBe('вызов на е 38 двигатель');
    expect(pickBestTranscript(['пауза', 'пауза'], labels)).toBe('пауза');
    expect(pickBestTranscript(['бла бла', 'погода ясно'], labels)).toBe('погода ясно');
  });
});

describe('Voice Command Parser: аэропорт из OSM — номера с буквой (A27, B3, М12)', () => {
  // Метки как у Внуково из airportBuilder: латиница от терминала, кириллическая «М» у безымянных мест
  const labels = ['A27', 'A31', 'B1', 'B3', 'М12', 'М40', '34', '91'];
  const stand = (text: string) => {
    const a = parseVoiceCommandOffline(text, labels);
    return a.type === 'CREATE_TASK' ? labels.find(l => standMatches(a.standId, { id: l })) : a.type;
  };

  it('буква кириллицей, как пишет распознавание: «А27» — это стоянка A27', () => {
    expect(stand('А27 течь масла')).toBe('A27');
    expect(standMatches('А27', { id: 'UUWW_A27', label: 'A27' })).toBe(true);
  });

  it('буква отдельно и названием: «а 27», «эй 27», «эм двенадцать», «бэ три»', () => {
    expect(stand('а 27 течь масла')).toBe('A27');
    expect(stand('эй двадцать семь течь масла')).toBe('A27');
    expect(stand('эм двенадцать замена колеса')).toBe('М12');
    expect(stand('бэ три не горит лампа')).toBe('B3');
  });

  it('предлог не становится буквой, если такой номер без буквы есть: «в 34» — это 34', () => {
    expect(stand('в 34 замена колеса')).toBe('34');
    expect(stand('на 91 замена колеса')).toBe('91');
  });

  it('E1 — это E1, а не стоянка 1, даже если 1 тоже есть (Домодедово)', () => {
    const dme = ['1', '2', 'E1', 'E2', '67', '67A', '68'].map(l => ({ id: `UUDD_${l}`, label: l }));
    const labels2 = dme.map(s => s.label);
    const one = (text: string) => {
      const a = parseVoiceCommandOffline(text, labels2);
      return a.type === 'CREATE_TASK' ? findStand(a.standId, dme)?.label : a.type;
    };
    expect(one('е 1 течь масла')).toBe('E1');
    expect(one('1 течь масла')).toBe('1');
    expect(findStand('Е2', dme)?.label).toBe('E2');
  });

  it('буква после номера — MARS-вариант места: «67 а» — 67A, «67» — 67', () => {
    const labels2 = ['67', '67A', '68'];
    const a = parseVoiceCommandOffline('шестьдесят семь а течь масла', labels2);
    expect(a.type === 'CREATE_TASK' && a.standId.toUpperCase()).toBe('67A');
    const b = parseVoiceCommandOffline('на 67 течь масла', labels2);
    expect(b.type === 'CREATE_TASK' && b.standId).toBe('67');
  });

  it('отмена и пакет по номерам с буквой', () => {
    const c = parseVoiceCommandOffline('отмена а 27', labels);
    expect(c.type === 'CANCEL_TASKS' && c.standIds.map(id => labels.find(l => standMatches(id, { id: l })))).toEqual(['A27']);
    const b = parseVoiceCommandOffline('эм сорок и а тридцать один замена колеса', labels);
    expect(b.type === 'BATCH_CREATE_TASKS' && b.tasks.map(t => labels.find(l => standMatches(t.standId, { id: l })))).toEqual(['М40', 'A31']);
  });
});
