/** Голосом LineOps Copilot: ЧС объявляется и снимается, и не путается с AOG, вызовом и погодой */
import { describe, expect, it } from 'vitest';
import { resolveVoiceCommand } from '../voiceCommandParser';

const STANDS = ['7', '101', '102', '103', '104', '105', '114', '32', 'D24', 'B12'];
const say = (t: string) => resolveVoiceCommand(t, STANDS);

describe('голос: ЧС', () => {
  it('воздушная опасность на весь аэродром или комплекс, с причиной', () => {
    expect(say('воздушная тревога')).toMatchObject({ type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: 'ALL' });
    expect(say('режим ковёр на севере')).toMatchObject({ type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: 'NORTH', reason: 'Режим «Ковёр»' });
    expect(say('опасность бпла на юге')).toMatchObject({ type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: 'SOUTH', reason: 'Опасность БПЛА' });
    expect(say('ракетная опасность')).toMatchObject({ type: 'DECLARE_EMERGENCY', kind: 'AIR', reason: 'Ракетная опасность' });
  });

  it('пожар и предмет — круг вокруг названной стоянки (явно: ЧС, эвакуация, оцепление); гроза — весь аэродром', () => {
    expect(say('ЧС пожар на стоянке 104')).toMatchObject({ type: 'DECLARE_EMERGENCY', kind: 'FIRE', standId: '104' });
    expect(say('эвакуация разлив топлива у 32')).toMatchObject({ type: 'DECLARE_EMERGENCY', kind: 'FIRE', standId: '32', reason: 'Разлив топлива' });
    expect(say('подозрительный предмет у 105')).toMatchObject({ type: 'DECLARE_EMERGENCY', kind: 'BOMB', standId: '105' });
    expect(say('гроза')).toMatchObject({ type: 'DECLARE_EMERGENCY', kind: 'STORM', zone: 'ALL' });
  });

  it('отбой', () => {
    for (const t of ['отбой', 'отбой воздушной тревоги', 'отбой ЧС', 'сними ЧС']) expect(say(t).type, t).toBe('CLEAR_EMERGENCY');
  });

  it('не путается: «тревога» по вызову — AOG, вызов с пожаром двигателя — вызов, сценарий — сценарий', () => {
    expect(say('104 теперь тревога').type).not.toBe('DECLARE_EMERGENCY');
    expect(say('вызов на 104 пожар двигателя').type).not.toBe('DECLARE_EMERGENCY');
    // Пожар у борта без слова «ЧС» — вызов к борту, как было всегда
    expect(say('на 7 пожар').type).toBe('CREATE_TASK');
    expect(say('запусти сценарий воздушная опасность').type).toBe('RUN_SCENARIO');
    expect(say('объяви ЧС')).toMatchObject({ type: 'UNKNOWN' });
  });
});
