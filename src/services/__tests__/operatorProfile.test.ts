import { describe, it, expect, beforeEach } from 'vitest';
import {
  formatShortName,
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
    expect(isProfileConfirmedForShift('SHIFT-42')).toBe(true);
    expect(isProfileConfirmedForShift('SHIFT-NEW')).toBe(false);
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
});
