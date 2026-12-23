/**
 * Регрессия живой проверки: «отмена» не работала.
 *  - контекст «последних» хранил стоянку как «Стоянка 10», и «отмена» без номера искала вызов на ней вхолостую;
 *  - «сними/убери вызов на 104» создавало новый вызов;
 *  - слова перед командой («да отмена 104») и искажения («отменяй») тоже создавали вызов;
 *  - «Отмена.» с точкой не принималась.
 */
import { describe, it, expect } from 'vitest';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { buildCallTask } from '../callFactory';
import { buildVoiceRecentCalls, voiceStandLabel } from '../voiceContext';
import { resolveVoiceCommand, standMatches, parseVoiceCommandOffline } from '../voiceCommandParser';

const KNOWN = ['2', '7', '10', '16', '104', '105', '115', '133'];
const CTX = { recent: [{ standId: '104', defectId: 'ATA72', defectName: 'x', priority: 'ROUTINE' as const, active: true }] };
const cancelOf = (s: string) => {
  const a = parseVoiceCommandOffline(s, KNOWN, CTX);
  return a.type === 'CANCEL_TASKS' ? a.standIds : a.type;
};

describe('синонимы и вставные слова в отмене', () => {
  it('«сними/убери/удали вызов» это отмена, а не новый вызов', () => {
    for (const s of ['снять вызов 104', 'сними вызов на 104', 'убери вызов на 104', 'удали вызов 104', 'удалите заявку на 104', 'убери лишний вызов на 104']) {
      expect(cancelOf(s), s).toEqual(['104']);
    }
  });

  it('слова перед глаголом не мешают', () => {
    for (const s of ['да отмена 104', 'ну отмена 104', 'пожалуйста отмена 104', 'так отмена вызова на 104', 'слушай давай отмена 104']) {
      expect(cancelOf(s), s).toEqual(['104']);
    }
  });

  it('искажения глагола', () => {
    for (const s of ['отменяй 104', 'отмене 104', 'от мена 104', 'отмену 104', 'отмените вызов на 104', 'отмены 104']) {
      expect(cancelOf(s), s).toEqual(['104']);
    }
  });

  it('точка и запятая в конце реплики', () => {
    expect(cancelOf('Отмена.')).toEqual(['104']);
    expect(cancelOf('Отмена вызова на 104.')).toEqual(['104']);
    expect(cancelOf('Отмена, 104')).toEqual(['104']);
    expect(cancelOf('отмена. 104')).toEqual(['104']);
  });

  it('«убери» без слова про вызов не отмена', () => {
    expect(parseVoiceCommandOffline('убери шум на 104', KNOWN, CTX).type).not.toBe('CANCEL_TASKS');
  });

  it('фраза с «отмена» внутри причины по-прежнему вызов', () => {
    expect(parseVoiceCommandOffline('на 104 отмена вылета течь масла', KNOWN, CTX).type).toBe('CREATE_TASK');
  });
});

describe('контекст последних вызовов из движка', () => {
  const setup = () => {
    let clock = 1_760_000_000_000;
    const engine = new ShiftEngine({ airfieldMode: 'SVO', now: () => clock, simSpeed: 5 });
    const stands = engine.getStands();
    const known = stands.map(s => s.label || s.id);
    const create = (label: string, defectId = 'ATA72') => {
      const stand = stands.find(s => standMatches(label, s))!;
      const task = buildCallTask({ id: `T-${Math.floor(Math.random() * 1e6)}`, stand, defectId })!;
      engine.dispatch({ type: 'CREATE_CALL', task });
    };
    const ctx = () => ({ recent: buildVoiceRecentCalls(engine.getState().tasks, stands) });
    const cancelStands = (a: ReturnType<typeof resolveVoiceCommand>) => {
      expect(a.type).toBe('CANCEL_TASKS');
      return a.type === 'CANCEL_TASKS' ? a.standIds : [];
    };
    /** то же, что делает обработчик в App: ищет открытые вызовы на названных стоянках */
    const activeOn = (standId: string) => engine.getState().tasks.filter(t =>
      t.status !== 'COMPLETED' && standMatches(standId, { id: t.standId, label: stands.find(s => s.id === t.standId)?.label }));
    return { engine, stands, known, create, ctx, cancelStands, activeOn, tick: () => { for (let i = 0; i < 4; i++) { clock += 500; engine.advance(0.5); } } };
  };

  it('«Стоянка 10» превращается в «10»', () => {
    expect(voiceStandLabel('Стоянка 10')).toBe('10');
    expect(voiceStandLabel('стоянка D24')).toBe('D24');
    expect(voiceStandLabel('104')).toBe('104');
  });

  it('стоянка в контексте названа так, как её называют голосом', () => {
    const { create, ctx, known } = setup();
    create(known[3]);
    expect(ctx().recent[0].standId).toBe(known[3]);
    expect(ctx().recent[0].standId).not.toMatch(/стоянка/i);
  });

  it('«отмена» без номера действительно снимает последний вызов', () => {
    const { engine, create, ctx, known, cancelStands, activeOn, tick } = setup();
    create(known[3]);
    tick();
    const a = resolveVoiceCommand('Отмена.', known, [], ctx());
    const [standId] = cancelStands(a);
    expect(standId).toBe(known[3]);
    const active = activeOn(standId);
    expect(active).toHaveLength(1);                       // раньше здесь было 0: искали «Стоянка 10»
    active.forEach(t => engine.dispatch({ type: 'CANCEL_CALL', taskId: t.id }));
    expect(engine.getState().tasks).toHaveLength(0);
  });

  it('«отмена» снимает именно последний, а не первый вызов', () => {
    const { engine, create, ctx, known, cancelStands, activeOn } = setup();
    create(known[2]);
    create(known[5]);
    const [standId] = cancelStands(resolveVoiceCommand('отмени последний', known, [], ctx()));
    expect(standId).toBe(known[5]);
    activeOn(standId).forEach(t => engine.dispatch({ type: 'CANCEL_CALL', taskId: t.id }));
    expect(engine.getState().tasks.map(t => t.standLabel.replace(/\D/g, ''))).toEqual([known[2]]);
  });

  it('«теперь тревога» без номера повышает последний вызов', () => {
    const { create, ctx, known } = setup();
    create(known[4]);
    const a = resolveVoiceCommand('теперь тревога', known, [], ctx());
    expect(a.type).toBe('PROMOTE_AOG');
    if (a.type === 'PROMOTE_AOG') expect(a.standId).toBe(known[4]);
  });

  it('«ещё один на 16» берёт причину последнего вызова', () => {
    const { create, ctx, known } = setup();
    create(known[1], 'ATA32');
    const a = resolveVoiceCommand(`ещё один на ${known[6]}`, known, [], ctx());
    expect(a.type).toBe('CREATE_TASK');
    if (a.type === 'CREATE_TASK') {
      expect(a.defectId).toBe('ATA32');
      expect(a.standId).toBe(known[6]);
    }
  });
});
