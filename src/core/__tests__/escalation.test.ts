import { describe, it, expect } from 'vitest';
import { buildEscalation } from '../escalation';

describe('escalation: эскалация начальнику смены', () => {
  it('регламент выполним — эскалации нет', () => {
    expect(buildEscalation({ slaLimitMinutes: 15, bestEtaMinutes: 12.3, busyQualified: 0, notQualified: 4 })).toBeNull();
  });

  it('граница: ровно 15 минут — ещё в регламенте', () => {
    expect(buildEscalation({ slaLimitMinutes: 15, bestEtaMinutes: 15, busyQualified: 0, notQualified: 0 })).toBeNull();
  });

  it('превышение регламента: считает минуты сверх', () => {
    const e = buildEscalation({ slaLimitMinutes: 15, bestEtaMinutes: 22.54, busyQualified: 2, notQualified: 1 })!;
    expect(e.reason).toBe('SLA_BREACH');
    expect(e.level).toBe('SHIFT_LEAD');
    expect(e.minutesOver).toBe(7.5);
    expect(e.bestEtaMinutes).toBe(22.5);
    expect(e.busyQualified).toBe(2);
  });

  it('допущенные есть, но все заняты', () => {
    const e = buildEscalation({ slaLimitMinutes: 15, bestEtaMinutes: null, busyQualified: 3, notQualified: 5 })!;
    expect(e.reason).toBe('NO_QUALIFIED_FREE');
    expect(e.bestEtaMinutes).toBeNull();
    expect(e.message).toContain('заняты 3');
  });

  it('допущенных нет вовсе', () => {
    const e = buildEscalation({ slaLimitMinutes: 15, bestEtaMinutes: null, busyQualified: 0, notQualified: 9 })!;
    expect(e.reason).toBe('NO_STAFF');
    expect(e.minutesOver).toBe(0);
  });

  it('учитывает нестандартный регламент', () => {
    const e = buildEscalation({ slaLimitMinutes: 10, bestEtaMinutes: 12, busyQualified: 0, notQualified: 0 })!;
    expect(e.reason).toBe('SLA_BREACH');
    expect(e.minutesOver).toBe(2);
  });

  it('нет требуемого спецтранспорта в автопарках — NO_VEHICLE', () => {
    const e = buildEscalation({
      slaLimitMinutes: 15,
      bestEtaMinutes: null,
      busyQualified: 0,
      notQualified: 0,
      noVehicle: true,
      vehicleLabel: 'Автовышка'
    })!;
    expect(e.reason).toBe('NO_VEHICLE');
    expect(e.level).toBe('SHIFT_LEAD');
    expect(e.message).toContain('Автовышка');
  });
});
