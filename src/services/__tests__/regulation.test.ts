import { describe, it, expect, beforeEach } from 'vitest';
import { DEFAULT_REGULATION, getRegulation, resetRegulation, setRegulation, simulatedWorkSec, REGULATION_LIMITS } from '../regulation';
import { buildCallTask } from '../callFactory';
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
});
