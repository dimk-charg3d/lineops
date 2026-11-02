/**
 * Переход из кабинета начальника на карту диспетчерской: кабинет не рисует
 * вторую карту, а открывает основное рабочее место и подсвечивает вызов или
 * сотрудника. Выбор переживает загрузку через localStorage.
 */
export interface MapFocus {
  standId?: string;
  workerId?: string;
  taskId?: string;
}

const KEY = 'lineops.mapFocus.v1';

export function requestMapFocus(focus: MapFocus): void {
  try { localStorage.setItem(KEY, JSON.stringify(focus)); } catch { /* без хранилища */ }
  // Кабинет живёт по hash-маршруту; основное место — тот же адрес без hash
  window.location.href = `${window.location.pathname}${window.location.search}`;
}

export function takeMapFocus(): MapFocus | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    localStorage.removeItem(KEY);
    const v = JSON.parse(raw) as MapFocus;
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}
