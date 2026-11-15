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

export type OperatorRole = 'SHIFT_LEAD' | 'DISPATCHER';

export interface OperatorProfile {
  fullName: string;
  shortName: string;
  tabNo: string;
  role: OperatorRole;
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

const getRoleStorageKey = (role: OperatorRole) => `${STORAGE_KEY}.${role}`;
const getRoleShiftKey = (role: OperatorRole) => `${SHIFT_STORAGE_KEY}.${role}`;

function parseProfile(raw: string | null, fallbackRole?: OperatorRole): OperatorProfile | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.fullName === 'string' && typeof parsed.tabNo === 'string') {
      const parsedRole: OperatorRole = parsed.role === 'SHIFT_LEAD' ? 'SHIFT_LEAD' : 'DISPATCHER';
      return {
        fullName: parsed.fullName,
        shortName: parsed.shortName || formatShortName(parsed.fullName),
        tabNo: parsed.tabNo,
        role: fallbackRole ?? parsedRole
      };
    }
  } catch {
    // ignore parse errors
  }
  return null;
}

export function loadStoredOperatorProfile(role?: OperatorRole): OperatorProfile | null {
  try {
    if (role) {
      const roleProfile = parseProfile(localStorage.getItem(getRoleStorageKey(role)), role);
      if (roleProfile) return roleProfile;

      // Fallback: check legacy global key ONLY if role matches
      const legacyProfile = parseProfile(localStorage.getItem(STORAGE_KEY));
      if (legacyProfile && legacyProfile.role === role) {
        return legacyProfile;
      }
      return null;
    }

    const globalProfile = parseProfile(localStorage.getItem(STORAGE_KEY));
    if (globalProfile) return globalProfile;
    return loadStoredOperatorProfile('DISPATCHER') || loadStoredOperatorProfile('SHIFT_LEAD');
  } catch {
    // Режим без хранилища
  }
  return null;
}

export function loadStoredPartnerProfile(): OperatorProfile | null {
  try {
    return parseProfile(localStorage.getItem(PARTNER_STORAGE_KEY));
  } catch {
    // Режим без хранилища
  }
  return null;
}

export function saveStoredOperatorProfile(profile: OperatorProfile, shiftKey?: string): void {
  try {
    const serialized = JSON.stringify(profile);
    localStorage.setItem(getRoleStorageKey(profile.role), serialized);
    localStorage.setItem(STORAGE_KEY, serialized);

    if (shiftKey) {
      localStorage.setItem(getRoleShiftKey(profile.role), shiftKey);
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

export function isProfileConfirmedForShift(shiftKey: string, role?: OperatorRole): boolean {
  try {
    if (role) {
      const roleShiftKey = localStorage.getItem(getRoleShiftKey(role));
      const profile = loadStoredOperatorProfile(role);
      if (profile && roleShiftKey === shiftKey) {
        return true;
      }
      // Fallback: check legacy global storage key if role matches
      const legacyShiftKey = localStorage.getItem(SHIFT_STORAGE_KEY);
      const legacyProfile = parseProfile(localStorage.getItem(STORAGE_KEY));
      if (legacyProfile && legacyProfile.role === role && legacyShiftKey === shiftKey) {
        return true;
      }
      return false;
    }

    const storedShiftKey = localStorage.getItem(SHIFT_STORAGE_KEY);
    const profile = loadStoredOperatorProfile();
    return !!profile && storedShiftKey === shiftKey;
  } catch {
    return false;
  }
}
