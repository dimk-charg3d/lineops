/**
 * Регламент смены, который диспетчер может менять в настройках:
 * - норматив прибытия бригады к борту (по заданию 15 минут);
 * - во сколько раз сжат ремонт в симуляции (на борту 10–30 минут — в демо столько не ждут).
 * Значения берутся при создании вызова, поэтому уже идущие работы не пересчитываются.
 * Хранится в localStorage; без него (сервер, тесты) действуют значения по умолчанию.
 */

export interface Regulation {
  /** Норматив прибытия бригады, мин */
  slaMinutes: number;
  /** Ремонт на борту идёт в столько раз быстрее справочной длительности */
  repairSpeedup: number;
}

export const DEFAULT_REGULATION: Regulation = { slaMinutes: 15, repairSpeedup: 4 };
export const REGULATION_LIMITS = {
  slaMinutes: { min: 5, max: 60 },
  repairSpeedup: { min: 1, max: 20 }
};

const STORAGE_KEY = 'lineops.regulation';
let current: Regulation = load();

const clamp = (v: unknown, lim: { min: number; max: number }, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(lim.max, Math.max(lim.min, Math.round(v))) : fallback;

function normalize(r: Partial<Regulation>): Regulation {
  return {
    slaMinutes: clamp(r.slaMinutes, REGULATION_LIMITS.slaMinutes, DEFAULT_REGULATION.slaMinutes),
    repairSpeedup: clamp(r.repairSpeedup, REGULATION_LIMITS.repairSpeedup, DEFAULT_REGULATION.repairSpeedup)
  };
}

function load(): Regulation {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    return normalize(raw ? JSON.parse(raw) : {});
  } catch {
    return { ...DEFAULT_REGULATION };
  }
}

export function getRegulation(): Regulation {
  return current;
}

export function setRegulation(next: Partial<Regulation>): Regulation {
  current = normalize({ ...current, ...next });
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(current)); } catch { /* приватный режим */ }
  return current;
}

export function resetRegulation(): Regulation {
  return setRegulation(DEFAULT_REGULATION);
}

/** Справочная длительность работ → длительность в симуляции */
export const simulatedWorkSec = (catalogSec: number, reg: Regulation = current) =>
  Math.max(10, Math.round(catalogSec / reg.repairSpeedup));
