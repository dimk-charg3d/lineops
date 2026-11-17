import { describe, it, expect, beforeEach } from 'vitest';
import {
  formatShortName,
  validateOperatorName,
  validateTabNo,
  OPERATOR_PRESETS,
  loadStoredOperatorProfile,
  saveStoredOperatorProfile,
  loadStoredPartnerProfile,
  saveStoredPartnerProfile,
  isProfileConfirmedForShift,
  OperatorProfile
} from '../operatorProfile';

describe('operatorProfile', () => {
  let store: Record<string, string> = {};

  beforeEach(() => {
    store = {};
    const mockStorage = {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, val: string) => { store[key] = String(val); },
      removeItem: (key: string) => { delete store[key]; },
      clear: () => { store = {}; }
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      writable: true,
      configurable: true
    });
  });

  it('formats full name to short name with initials correctly', () => {
    expect(formatShortName('Фастовец Дмитрий Николаевич')).toBe('Фастовец Д.Н.');
    expect(formatShortName('Громов Виктор Сергеевич')).toBe('Громов В.С.');
    expect(formatShortName('Иванов Иван')).toBe('Иванов И.');
    expect(formatShortName('Петров')).toBe('Петров');
    expect(formatShortName('')).toBe('');
  });

  it('loads and saves profile to localStorage with shiftKey', () => {
    const profile: OperatorProfile = {
      fullName: 'Фастовец Дмитрий Николаевич',
      shortName: 'Фастовец Д.Н.',
      tabNo: '0001',
      role: 'SHIFT_LEAD'
    };

    saveStoredOperatorProfile(profile, 'SHIFT-42');
    expect(loadStoredOperatorProfile()).toEqual(profile);
    expect(loadStoredOperatorProfile('SHIFT_LEAD')).toEqual(profile);
    expect(loadStoredOperatorProfile('DISPATCHER')).toBeNull();
    expect(isProfileConfirmedForShift('SHIFT-42')).toBe(true);
    expect(isProfileConfirmedForShift('SHIFT-42', 'SHIFT_LEAD')).toBe(true);
    expect(isProfileConfirmedForShift('SHIFT-42', 'DISPATCHER')).toBe(false);
    expect(isProfileConfirmedForShift('SHIFT-NEW')).toBe(false);
  });

  it('isolates dispatcher and shift lead logins and confirmations', () => {
    const disp: OperatorProfile = {
      fullName: 'Соколов Дмитрий Александрович',
      shortName: 'Соколов Д.А.',
      tabNo: '0142',
      role: 'DISPATCHER'
    };
    const lead: OperatorProfile = {
      fullName: 'Громов Виктор Сергеевич',
      shortName: 'Громов В.С.',
      tabNo: '0101',
      role: 'SHIFT_LEAD'
    };

    // 1. Dispatcher logs into shift ROOM-1
    saveStoredOperatorProfile(disp, 'ROOM-1');
    expect(isProfileConfirmedForShift('ROOM-1', 'DISPATCHER')).toBe(true);
    expect(isProfileConfirmedForShift('ROOM-1', 'SHIFT_LEAD')).toBe(false);
    expect(loadStoredOperatorProfile('DISPATCHER')).toEqual(disp);
    expect(loadStoredOperatorProfile('SHIFT_LEAD')).toBeNull();

    // 2. Shift lead subsequently logs into same shift ROOM-1
    saveStoredOperatorProfile(lead, 'ROOM-1');
    expect(isProfileConfirmedForShift('ROOM-1', 'DISPATCHER')).toBe(true);
    expect(isProfileConfirmedForShift('ROOM-1', 'SHIFT_LEAD')).toBe(true);
    expect(loadStoredOperatorProfile('DISPATCHER')).toEqual(disp);
    expect(loadStoredOperatorProfile('SHIFT_LEAD')).toEqual(lead);
  });

  it('loads and saves partner profile', () => {
    const partner: OperatorProfile = {
      fullName: 'Соколов Дмитрий Александрович',
      shortName: 'Соколов Д.А.',
      tabNo: '0142',
      role: 'DISPATCHER'
    };
    saveStoredPartnerProfile(partner);
    expect(loadStoredPartnerProfile()).toEqual(partner);
    saveStoredPartnerProfile(null);
    expect(loadStoredPartnerProfile()).toBeNull();
  });

  it('provides standard aerospace presets', () => {
    expect(OPERATOR_PRESETS.length).toBeGreaterThan(3);
    const gromov = OPERATOR_PRESETS.find(p => p.tabNo === '0101');
    expect(gromov).toBeDefined();
    expect(gromov?.role).toBe('SHIFT_LEAD');
  });

  it('validates operator full names accurately', () => {
    expect(validateOperatorName('Фастовец Дмитрий Николаевич').valid).toBe(true);
    expect(validateOperatorName('Фастовец Дмитрий Николаевич').normalized).toBe('Фастовец Дмитрий Николаевич');
    expect(validateOperatorName('соколов дмитрий александрович').normalized).toBe('Соколов Дмитрий Александрович');
    expect(validateOperatorName('Фастовец Д.Н.').valid).toBe(true);
    expect(validateOperatorName('Мамин-Сибиряк Дмитрий Наркисович').valid).toBe(true);
    expect(validateOperatorName('John Doe').valid).toBe(true);

    // Invalid cases
    expect(validateOperatorName('').valid).toBe(false);
    expect(validateOperatorName('   ').valid).toBe(false);
    expect(validateOperatorName('Иванов').valid).toBe(false); // Only 1 word
    expect(validateOperatorName('123 456').valid).toBe(false); // Numbers
    expect(validateOperatorName('Иванов 123').valid).toBe(false);
    expect(validateOperatorName('Иванов @Петров').valid).toBe(false); // Special characters
    expect(validateOperatorName('а б').valid).toBe(false); // Single letters without dot
  });

  it('validates operator tab numbers accurately', () => {
    expect(validateTabNo('0001').valid).toBe(true);
    expect(validateTabNo('0142').valid).toBe(true);
    expect(validateTabNo('TAB-10').valid).toBe(true);

    expect(validateTabNo('').valid).toBe(false);
    expect(validateTabNo('   ').valid).toBe(false);
    expect(validateTabNo('12345678901').valid).toBe(false); // > 10 chars
    expect(validateTabNo('01@42').valid).toBe(false);
  });
});
