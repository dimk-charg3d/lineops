import { describe, it, expect } from 'vitest';
import { parseVoiceCommandOffline, extractVehicleFromSpeech, extractPartFromSpeech } from '../voiceCommandParser';

describe('Multi-Intent Slot Filling & Composite Commands', () => {
  it('извлекает спецтехнику из перронных фраз', () => {
    expect(extractVehicleFromSpeech('отправь с гидротележкой')?.kind).toBe('HYDRAULIC_CART');
    expect(extractVehicleFromSpeech('нужна автовышка на борт')?.kind).toBe('LIFT');
    expect(extractVehicleFromSpeech('подключи апа')?.kind).toBe('GPU');
    expect(extractVehicleFromSpeech('привезите азотку')?.kind).toBe('NITROGEN_CART');
    expect(extractVehicleFromSpeech('потребуется маслозаправщик')?.kind).toBe('OIL_TRUCK');
  });

  it('извлекает бронь детали со склада ЗИП', () => {
    const part1 = extractPartFromSpeech('закажи штуцер со склада');
    expect(part1?.orderPart).toBe(true);
    expect(part1?.partName).toContain('Штуцер');

    const part2 = extractPartFromSpeech('забронируй прокладку из зип');
    expect(part2?.orderPart).toBe(true);

    const part3 = extractPartFromSpeech('нужен новый датчик со склада');
    expect(part3?.orderPart).toBe(true);
  });

  it('распознает сложную составную реплику в одно касание и разбивает на 4 атомарных шага', () => {
    const phrase = 'Копилот, на стоянке 42 течь гидросистемы, статус AOG, отправь туда ближайшего B1 с гидротележкой и закажи штуцер со склада';
    const action = parseVoiceCommandOffline(phrase, ['42', '104', '115']);

    expect(action.type).toBe('COMPOSITE_DISPATCH');
    if (action.type !== 'COMPOSITE_DISPATCH') return;

    expect(action.standId).toBe('42');
    expect(action.priority).toBe('AOG');
    expect(action.ataChapter).toBe('29');
    expect(action.requiredVehicle).toBe('HYDRAULIC_CART');
    expect(action.partName).toContain('Штуцер');
    expect(action.orderPart).toBe(true);

    // 4 атомарных шага
    expect(action.atomicSteps).toHaveLength(4);
    expect(action.atomicSteps[0].id).toBe('defect');
    expect(action.atomicSteps[0].title).toContain('ATA 29');

    expect(action.atomicSteps[1].id).toBe('priority');
    expect(action.atomicSteps[1].detail).toContain('AOG');

    expect(action.atomicSteps[2].id).toBe('crew_vehicle');
    expect(action.atomicSteps[2].detail).toContain('B1');
    expect(action.atomicSteps[2].detail).toContain('Гидротележка');

    expect(action.atomicSteps[3].id).toBe('spare_part');
    expect(action.atomicSteps[3].detail).toContain('Штуцер');
  });

  it('распознает составную команду со связкой борта и ICAO стороны полосы/стоянки', () => {
    const phrase = 'борт восемьдесят девять ноль четырнадцать на двадцать четыре правая течь гидросистемы, AOG, отправь B1 с гидротележкой и штуцер со склада';
    const action = parseVoiceCommandOffline(phrase, ['24R', '24L', '42']);

    expect(action.type).toBe('COMPOSITE_DISPATCH');
    if (action.type !== 'COMPOSITE_DISPATCH') return;

    expect(action.standId).toBe('24R');
    expect(action.aircraftReg).toBe('RA-89014');
    expect(action.priority).toBe('AOG');
    expect(action.requiredVehicle).toBe('HYDRAULIC_CART');
    expect(action.atomicSteps).toHaveLength(4);
  });
});
