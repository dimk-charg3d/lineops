/**
 * ============================================================================
 * ПРОФИЛЬ ОПЕРАТОРА РАБОЧЕГО МЕСТА (OPERATOR PROFILE)
 * ----------------------------------------------------------------------------
 * Хранит ФИО, табельный номер и роль оператора (диспетчер / начальник смены),
 * заступившего на дежурство на данном терминале/устройстве.
 * Используется для подписи сертификатов допуска к вылету (CRS), журнала ТО
 * и регистрации действий в аудит-логе смены.
 * ============================================================================
 */

export interface OperatorProfile {
  fullName: string;
  shortName: string;
  tabNo: string;
  role: 'SHIFT_LEAD' | 'DISPATCHER';
}

export const OPERATOR_PRESETS: OperatorProfile[] = [
  {
    fullName: 'Громов Виктор Сергеевич',
    shortName: 'Громов В.С.',
    tabNo: '0101',
    role: 'SHIFT_LEAD'
  },
  {
    fullName: 'Фастовец Дмитрий Николаевич',
    shortName: 'Фастовец Д.Н.',
    tabNo: '0001',
    role: 'SHIFT_LEAD'
  },
  {
    fullName: 'Глушенков Михаил Юрьевич',
    shortName: 'Глушенков М.Ю.',
    tabNo: '0205',
    role: 'SHIFT_LEAD'
  },
  {
    fullName: 'Соколов Дмитрий Александрович',
    shortName: 'Соколов Д.А.',
    tabNo: '0142',
    role: 'DISPATCHER'
  },
  {
    fullName: 'Козлова Мария Игоревна',
    shortName: 'Козлова М.И.',
    tabNo: '0118',
    role: 'DISPATCHER'
  },
  {
    fullName: 'Беляев Роман Андреевич',
    shortName: 'Беляев Р.А.',
    tabNo: '0164',
    role: 'DISPATCHER'
  },
  {
    fullName: 'Павлов Григорий Сергеевич',
    shortName: 'Павлов Г.С.',
    tabNo: '0312',
    role: 'DISPATCHER'
  }
];

export function formatShortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} ${parts[1][0]}.`;
  return `${parts[0]} ${parts[1][0]}.${parts[2][0]}.`;
}

const STORAGE_KEY = 'lineops.operatorProfile';
const PARTNER_STORAGE_KEY = 'lineops.operatorProfile.partner';
const SHIFT_STORAGE_KEY = 'lineops.operatorProfile.shiftKey';

export function loadStoredOperatorProfile(): OperatorProfile | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.fullName === 'string' && typeof parsed.tabNo === 'string') {
      return {
        fullName: parsed.fullName,
        shortName: parsed.shortName || formatShortName(parsed.fullName),
        tabNo: parsed.tabNo,
        role: parsed.role === 'SHIFT_LEAD' ? 'SHIFT_LEAD' : 'DISPATCHER'
      };
    }
  } catch {
    // Режим без хранилища
  }
  return null;
}

export function loadStoredPartnerProfile(): OperatorProfile | null {
  try {
    const raw = localStorage.getItem(PARTNER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.fullName === 'string' && typeof parsed.tabNo === 'string') {
      return {
        fullName: parsed.fullName,
        shortName: parsed.shortName || formatShortName(parsed.fullName),
        tabNo: parsed.tabNo,
        role: parsed.role === 'SHIFT_LEAD' ? 'SHIFT_LEAD' : 'DISPATCHER'
      };
    }
  } catch {
    // Режим без хранилища
  }
  return null;
}

export function saveStoredOperatorProfile(profile: OperatorProfile, shiftKey?: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
    if (shiftKey) {
      localStorage.setItem(SHIFT_STORAGE_KEY, shiftKey);
    }
  } catch {
    // Режим без хранилища
  }
}

export function saveStoredPartnerProfile(profile: OperatorProfile | null): void {
  try {
    if (profile) {
      localStorage.setItem(PARTNER_STORAGE_KEY, JSON.stringify(profile));
    } else {
      localStorage.removeItem(PARTNER_STORAGE_KEY);
    }
  } catch {
    // Режим без хранилища
  }
}

export function isProfileConfirmedForShift(shiftKey: string): boolean {
  try {
    const storedShiftKey = localStorage.getItem(SHIFT_STORAGE_KEY);
    const profile = loadStoredOperatorProfile();
    return !!profile && storedShiftKey === shiftKey;
  } catch {
    return false;
  }
}
