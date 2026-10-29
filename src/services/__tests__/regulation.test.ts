import { describe, it, expect, beforeEach } from 'vitest';
import { DEFAULT_REGULATION, getRegulation, resetRegulation, setRegulation, simulatedWorkSec, REGULATION_LIMITS } from '../regulation';
import { buildCallTask } from '../callFactory';
import { replyTimeoutSec } from '../../core/replyTimeouts';
import { SVO_STANDS, getFaultById } from '../../constants';

describe('Регламент смены', () => {
  beforeEach(() => { resetRegulation(); });

  it('по умолчанию: 15 минут и ремонт в 4 раза быстрее справочника', () => {
    expect(getRegulation()).toEqual(DEFAULT_REGULATION);
    expect(simulatedWorkSec(1800)).toBe(450);
  });

  it('значения ограничиваются допустимыми пределами', () => {
    setRegulation({ slaMinutes: 1, repairSpeedup: 500 });
    expect(getRegulation().slaMinutes).toBe(REGULATION_LIMITS.slaMinutes.min);
    expect(getRegulation().repairSpeedup).toBe(REGULATION_LIMITS.repairSpeedup.max);
    setRegulation({ slaMinutes: Number.NaN });
    expect(getRegulation().slaMinutes).toBe(DEFAULT_REGULATION.slaMinutes);
  });

  it('новый вызов получает норматив и длительность ремонта из настроек', () => {
    const fault = getFaultById('fault_chip_detector')!;
    setRegulation({ slaMinutes: 20, repairSpeedup: 2 });
    const t = buildCallTask({ id: 'T1', stand: SVO_STANDS[0], faultId: fault.id })!;
    expect(t.slaLimitMinutes).toBe(20);
    expect(t.targetWorkSec).toBe(fault.workSec / 2);
  });

  it('приоритет по умолчанию — AOG, неизвестное значение сводится к нему', () => {
    expect(getRegulation().priorityMode).toBe('AOG_FIRST');
    setRegulation({ priorityMode: 'SLA_FIRST' });
    expect(getRegulation().priorityMode).toBe('SLA_FIRST');
    setRegulation({ priorityMode: 'что-то' as never });
    expect(getRegulation().priorityMode).toBe('AOG_FIRST');
  });

  it('время ожидания ответа берётся из настроек и ограничено пределами', () => {
    expect(replyTimeoutSec('AOG')).toBe(60);
    expect(replyTimeoutSec('URGENT')).toBe(180);
    setRegulation({ replySec: 120, aogReplySec: 15 });
    expect(replyTimeoutSec('AOG')).toBe(15);
    expect(replyTimeoutSec('ROUTINE')).toBe(120);
    setRegulation({ replySec: 99999, aogReplySec: 1 });
    expect(getRegulation().replySec).toBe(REGULATION_LIMITS.replySec.max);
    expect(getRegulation().aogReplySec).toBe(REGULATION_LIMITS.aogReplySec.min);
  });
});
