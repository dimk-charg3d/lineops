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

/** Запомнить, что подсветить на карте; переход делает вызывающий после смены роли */
export function setMapFocus(focus: MapFocus): void {
  try { localStorage.setItem(KEY, JSON.stringify(focus)); } catch { /* без хранилища */ }
}

/**
 * Перейти в интерфейс выбранной роли. Hash-маршрут сам по себе не перезагружает
 * документ, поэтому после смены адреса явно перезагружаем вкладку.
 */
export function openRoleUi(role: 'DISPATCHER' | 'SHIFT_LEAD', tab?: string): void {
  try {
    sessionStorage.setItem('lineops.splash', '1');
    localStorage.setItem('lineops.splash', '1');
    localStorage.setItem('lineops.hide_blueprint_guide', '1');
  } catch { /* без хранилища */ }
  if (role === 'SHIFT_LEAD') window.location.hash = tab ? `#/shift-lead?tab=${tab}` : '#/shift-lead';
  else window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  window.location.reload();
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
