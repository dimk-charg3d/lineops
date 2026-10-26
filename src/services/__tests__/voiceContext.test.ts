/**
 * Голосовые ссылки на последние вызовы: «ещё один на 16», «то же что на 104 на 115»,
 * «104 теперь тревога», «отмена». Без недавнего вызова такие фразы не распознаются.
 */
import { describe, it, expect } from 'vitest';
import { parseVoiceCommandOffline, resolveVoiceCommand, type VoiceContext } from '../voiceCommandParser';

const STANDS = ['104', '115', '133', '16', '7'];
const CTX: VoiceContext = {
  recent: [
    { standId: '104', defectId: 'ATA72', defectName: 'Течь масла', priority: 'URGENT', crew: [{ categoryCode: 'B1', count: 2 }], active: true },
    { standId: '115', defectId: 'ATA32', defectName: 'Пробита шина', priority: 'ROUTINE', active: true },
    { standId: '133', defectId: 'ATA34', defectName: 'Отказ авионики', priority: 'AOG', active: false }
  ]
};
/** null: вызовов в памяти нет совсем */
const parse = (s: string, ctx: VoiceContext | null = CTX) => parseVoiceCommandOffline(s, STANDS, ctx ?? undefined);

describe('копия недавнего вызова', () => {
  it('«ещё один на 16» повторяет последний вызов', () => {
    const a = parse('ещё один на 16');
    expect(a.type).toBe('CREATE_TASK');
    if (a.type === 'CREATE_TASK') {
      expect([a.standId, a.defectId, a.priority]).toEqual(['16', 'ATA72', 'URGENT']);
      expect(a.crew).toEqual([{ categoryCode: 'B1', count: 2 }]);
    }
  });

  it('«то же на 7», «такой же на 7», «аналогично на 7»', () => {
    for (const s of ['то же на 7', 'такой же на 7', 'аналогично на 7', 'как предыдущий на 7']) {
      const a = parse(s);
      expect(a.type, s).toBe('CREATE_TASK');
      if (a.type === 'CREATE_TASK') expect([a.standId, a.defectId], s).toEqual(['7', 'ATA72']);
    }
  });

  it('«то же что на 115 на 16» берёт образец с названной стоянки', () => {
    const a = parse('то же что на 115 на 16');
    expect(a.type).toBe('CREATE_TASK');
    if (a.type === 'CREATE_TASK') expect([a.standId, a.defectId, a.priority]).toEqual(['16', 'ATA32', 'ROUTINE']);
  });

  it('несколько целей: пакет', () => {
    const a = parse('ещё один на 16 и на 7');
    expect(a.type).toBe('BATCH_CREATE_TASKS');
    if (a.type === 'BATCH_CREATE_TASKS') expect(a.tasks.map(t => t.standId)).toEqual(['16', '7']);
  });

  it('слово приоритета в фразе перекрывает исходный', () => {
    const a = parse('ещё один на 16 тревога');
    if (a.type === 'CREATE_TASK') expect(a.priority).toBe('AOG'); else expect.fail(a.type);
  });

  it('без недавних вызовов не распознаётся', () => {
    for (const ctx of [null, { recent: [] }]) {
      const a = parse('ещё один на 16', ctx);
      expect(a.type).toBe('UNKNOWN');
      if (a.type === 'UNKNOWN') expect(a.reason).toContain('нет недавнего вызова');
    }
  });

  it('образца нет среди последних: не распознаётся', () => {
    const a = parse('то же что на 7 на 16');
    expect(a.type).toBe('UNKNOWN');
  });

  it('стоянку нужно назвать', () => {
    expect(parse('ещё один').type).toBe('UNKNOWN');
  });

  it('«ещё один Б1 на 104» это состав, а не копия', () => {
    const a = parse('на 104 течь масла и ещё один Б1');
    expect(a.type).toBe('CREATE_TASK');
  });
});

describe('«теперь тревога»', () => {
  it('со стоянкой повышает вызов на ней', () => {
    for (const s of ['104 теперь тревога', 'на 115 теперь тревога', 'переведи 115 в аог', 'сделай 104 срочным аог']) {
      const a = parse(s);
      expect(a.type, s).toBe('PROMOTE_AOG');
    }
    const a = parse('на 115 теперь тревога');
    if (a.type === 'PROMOTE_AOG') expect(a.standId).toBe('115');
  });

  it('без стоянки берёт последний открытый вызов', () => {
    const a = parse('теперь тревога');
    expect(a.type).toBe('PROMOTE_AOG');
    if (a.type === 'PROMOTE_AOG') expect(a.standId).toBe('104');
  });

  it('без контекста не распознаётся', () => {
    expect(parse('теперь тревога', null).type).toBe('UNKNOWN');
    expect(parse('теперь тревога', { recent: [{ ...CTX.recent[2] }] }).type).toBe('UNKNOWN');
  });

  it('причина в фразе означает новый вызов, а не повышение', () => {
    expect(parse('на 7 теперь тревога течь масла').type).toBe('CREATE_TASK');
  });

  it('две стоянки не повышаются разом', () => {
    expect(parse('104 и 115 теперь тревога').type).toBe('UNKNOWN');
  });
});

describe('«отмена» без номера', () => {
  it('«отмена» и «отмени последний» снимают последний открытый вызов', () => {
    for (const s of ['отмена', 'отмени последний', 'отмени предыдущий вызов', 'отмена его']) {
      const a = parse(s);
      expect(a.type, s).toBe('CANCEL_TASKS');
      if (a.type === 'CANCEL_TASKS') expect(a.standIds, s).toEqual(['104']);
    }
  });

  it('без открытых вызовов в контексте не распознаётся', () => {
    expect(parse('отмена', null).type).toBe('UNKNOWN');
    expect(parse('отмена', { recent: [{ ...CTX.recent[2] }] }).type).toBe('UNKNOWN');
  });

  it('со стоянкой контекст не нужен', () => {
    expect(parse('отмена 115', null).type).toBe('CANCEL_TASKS');
  });

  it('«отмена» с чужим словом не снимает последний вызов', () => {
    expect(parse('отмена полёта эвакуация').type).toBe('UNKNOWN');
  });
});

describe('resolveVoiceCommand с контекстом', () => {
  it('выбирает гипотезу, которая разбирается с контекстом', () => {
    const a = resolveVoiceCommand('ещё один на 16', STANDS, [], CTX);
    expect(a.type).toBe('CREATE_TASK');
  });
});

describe('ссылки на последний вызов другими словами', () => {
  it('«туда же ещё на 16», «аналогичный на 7», «повтори на 7» копируют последний вызов', () => {
    for (const [s, stand] of [['туда же ещё на 16', '16'], ['аналогичный на 7', '7'], ['повтори на 7', '7']] as const) {
      const a = parse(s);
      expect(a.type, s).toBe('CREATE_TASK');
      if (a.type === 'CREATE_TASK') expect([a.standId, a.defectId, a.priority], s).toEqual([stand, 'ATA72', 'URGENT']);
    }
  });

  it('«отставить», «забудь» снимают последний открытый вызов', () => {
    for (const s of ['отставить', 'забудь']) {
      const a = parse(s);
      expect(a.type, s).toBe('CANCEL_TASKS');
      if (a.type === 'CANCEL_TASKS') expect(a.standIds, s).toEqual(['104']);
    }
  });

  it('«115 тревога» при открытом вызове на 115 повышает его, а не создаёт второй', () => {
    const a = parse('115 тревога');
    expect(a.type).toBe('PROMOTE_AOG');
    if (a.type === 'PROMOTE_AOG') expect(a.standId).toBe('115');
  });

  it('«16 тревога» без открытого вызова на 16 — новый вызов AOG', () => {
    const a = parse('16 тревога');
    expect(a.type).toBe('CREATE_TASK');
    if (a.type === 'CREATE_TASK') expect([a.standId, a.priority]).toEqual(['16', 'AOG']);
  });

  it('«новый вызов на 115 тревога» — именно новый вызов, хоть на 115 и есть открытый', () => {
    expect(parse('новый вызов на 115 тревога').type).toBe('CREATE_TASK');
  });
});
