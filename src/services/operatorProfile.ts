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

export interface NameValidationResult {
  valid: boolean;
  error?: string;
  normalized?: string;
}

export function validateOperatorName(name: string): NameValidationResult {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (!trimmed) {
    return { valid: false, error: 'Укажите фамилию и имя' };
  }

  // Только буквы (кириллица, латиница), дефис, апостроф и точки
  const allowedChars = /^[a-zA-Zа-яА-ЯёЁ\s\-'.]+$/;
  if (!allowedChars.test(trimmed)) {
    return { valid: false, error: 'ФИО может содержать только буквы и дефис (без цифр и символов)' };
  }

  // Формат с фамилией и инициалами: "Фастовец Д.Н.", "Фастовец Д. Н.", "Фастовец Д." (фамилия от 2 букв)
  const initialsMatch = trimmed.match(/^([a-zA-Zа-яА-ЯёЁ\-']{2,})\s+([a-zA-Zа-яА-ЯёЁ])\.?\s*(?:([a-zA-Zа-яА-ЯёЁ])\.?)?$/);
  if (initialsMatch) {
    const [, last, i1, i2] = initialsMatch;
    // Если после фамилии одна буква без точки (например "Иванов а"), это не инициал, а опечатка
    const hasDot = trimmed.includes('.');
    if (!hasDot && !i2) {
      return { valid: false, error: 'Укажите полное имя или инициал с точкой (например: Д.Н.)' };
    }
    const cleanLast = last.split('-').map(s => s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : '').join('-');
    const norm = i2
      ? `${cleanLast} ${i1.toUpperCase()}.${i2.toUpperCase()}.`
      : `${cleanLast} ${i1.toUpperCase()}.`;
    return { valid: true, normalized: norm };
  }

  const parts = trimmed.split(' ').filter(Boolean);
  if (parts.length < 2) {
    return { valid: false, error: 'Укажите как минимум фамилию и имя через пробел' };
  }

  for (const part of parts) {
    const cleanPart = part.replace(/\.$/, '');
    const subParts = cleanPart.split('-');
    for (const sub of subParts) {
      if (!sub) continue;
      // Слово в ФИО должно содержать минимум 2 буквы (если это не инициал с точкой)
      if (sub.length < 2 && !part.endsWith('.')) {
        return { valid: false, error: `Некорректная часть ФИО: «${part}» (слова должны содержать от 2 букв)` };
      }
    }
  }

  const normalized = parts.map(p => {
    return p.split('-').map(sub => {
      if (!sub) return '';
      if (/^[a-zA-Zа-яА-ЯёЁ]\.?$/.test(sub)) return sub.replace(/\.?$/, '.').toUpperCase();
      return sub[0].toUpperCase() + sub.slice(1).toLowerCase();
    }).join('-');
  }).join(' ');

  return { valid: true, normalized };
}

export function validateTabNo(tabNo: string): { valid: boolean; error?: string } {
  const trimmed = tabNo.trim();
  if (!trimmed) return { valid: false, error: 'Укажите табельный номер' };
  if (!/^[a-zA-Z0-9\-]{1,10}$/.test(trimmed)) {
    return { valid: false, error: 'Табельный номер должен содержать от 1 до 10 цифр/букв' };
  }
  return { valid: true };
}

export function formatShortName(fullName: string): string {
  const trimmed = fullName.trim();
  const withInitialsMatch = trimmed.match(/^([a-zA-Zа-яА-ЯёЁ\-']+)\s+([a-zA-Zа-яА-ЯёЁ])\.?\s*(?:([a-zA-Zа-яА-ЯёЁ])\.?)?$/);
  if (withInitialsMatch) {
    const [, last, i1, i2] = withInitialsMatch;
    const cleanLast = last.split('-').map(s => s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : '').join('-');
    return i2 ? `${cleanLast} ${i1.toUpperCase()}.${i2.toUpperCase()}.` : `${cleanLast} ${i1.toUpperCase()}.`;
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} ${parts[1][0].toUpperCase()}.`;
  return `${parts[0]} ${parts[1][0].toUpperCase()}.${parts[2][0].toUpperCase()}.`;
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

/** Синоним loadStoredOperatorProfile для удобства вызова */
export const loadOperatorProfile = loadStoredOperatorProfile;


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
