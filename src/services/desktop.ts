/**
 * ============================================================================
 * LINEOPS DESKTOP: СЕРВИС ИНТЕГРАЦИИ С ELECTRON
 * ----------------------------------------------------------------------------
 * Предоставляет безопасный доступ к нативным возможностям десктопной платформы:
 * системные уведомления, deep links (lineproxy://, lineops://), управление
 * окном и встроенный узел LineProxy.
 *
 * Если приложение открыто в браузере, на мобильном устройстве (APK) или в
 * автономном режиме (offline single-file), все вызовы безопасно деградируют
 * без ошибок и исключений.
 * ============================================================================
 */
import type { LineOpsDesktopApi, DesktopNotificationPayload, DesktopLineProxyStatus } from '../types/desktop';

/**
 * Проверка запуска в десктопном приложении Electron.
 */
export function isDesktopApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.lineopsDesktop?.isDesktop);
}

/**
 * Проверка запуска из AppImage (Linux).
 */
export function isAppImage(): boolean {
  return typeof window !== 'undefined' && Boolean(window.lineopsDesktop?.isAppImage);
}

/**
 * Управление окном десктопного приложения.
 */
export function minimizeDesktop(): void {
  getDesktopApi()?.minimize();
}

export function maximizeDesktop(): void {
  getDesktopApi()?.maximize();
}

export function closeDesktop(): void {
  getDesktopApi()?.close();
}

export function reloadDesktop(ignoreCache = false): void {
  getDesktopApi()?.reload?.(ignoreCache);
}

export function toggleFullscreenDesktop(): void {
  getDesktopApi()?.toggleFullscreen?.();
}

export function switchDesktopUrl(target: 'remote' | 'local'): void {
  getDesktopApi()?.switchUrl?.(target);
}

/**
 * Проверка, запущено ли приложение в режиме стенда/киоска (--stand / --kiosk).
 */
export async function isStandModeDesktop(): Promise<boolean> {
  const api = getDesktopApi();
  if (!api?.isStandMode) return false;
  try {
    return await api.isStandMode();
  } catch {
    return false;
  }
}

/**
 * Сброс стенда к эталонному демо-состоянию (seed/stand_demo.db).
 */
export async function resetStandDemoDesktop(): Promise<{ ok: boolean; error?: string }> {
  const api = getDesktopApi();
  if (!api?.resetStand) return { ok: false, error: 'Функция доступна только в десктопном приложении LineOps' };
  try {
    return await api.resetStand();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function getDesktopApi(): LineOpsDesktopApi | null {
  if (typeof window === 'undefined') return null;
  return window.lineopsDesktop ?? null;
}

/**
 * Отправка нативного системного уведомления ОС.
 * В обычном браузере безопасно использует Notification API (если выдано разрешение).
 */
export function notifyDesktop(
  title: string,
  body: string,
  opts?: { silent?: boolean; urgency?: 'normal' | 'critical' | 'low' }
): void {
  const api = getDesktopApi();
  if (api) {
    try {
      api.sendNotification({
        title,
        body,
        silent: opts?.silent,
        urgency: opts?.urgency
      });
      return;
    } catch {
      // Игнорируем сбои IPC
    }
  }

  // Fallback для стандартного браузера при наличии разрешений
  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, { body, silent: opts?.silent });
    } catch {
      // Игнорируем ограничения политик браузера
    }
  }
}

/**
 * Копирование текста в системный буфер обмена.
 */
export function copyDesktopText(text: string): void {
  const api = getDesktopApi();
  if (api) {
    try {
      api.copyToClipboard(text);
      return;
    } catch {
      // Fallback ниже
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => {});
  }
}

/**
 * Безопасное открытие внешней ссылки в стандартном браузере ОС.
 */
export function openDesktopExternal(url: string): void {
  const api = getDesktopApi();
  if (api) {
    try {
      api.openExternal(url);
      return;
    } catch {
      // Fallback ниже
    }
  }

  if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

/**
 * Сообщить десктопному приложению активную ссылку LineProxy
 * (для отображения в системном трее и быстрого копирования).
 */
export function setDesktopActiveLineProxyLink(link: string): void {
  try {
    getDesktopApi()?.setActiveLineProxyLink(link);
  } catch {
    // Игнорируем
  }
}

/**
 * Подписка на ссылки deep link от десктопного окружения.
 */
export function initDesktopProtocolBridge(onLink: (link: string) => void): () => void {
  const api = getDesktopApi();
  if (!api || typeof api.onProtocolLink !== 'function') {
    return () => {};
  }
  return api.onProtocolLink(onLink);
}

/**
 * Получение статуса встроенного узла LineProxy в десктопном приложении.
 */
export async function getDesktopLineProxyStatus(): Promise<DesktopLineProxyStatus | null> {
  const api = getDesktopApi();
  if (!api || typeof api.getLineProxyStatus !== 'function') return null;
  try {
    return await api.getLineProxyStatus();
  } catch {
    return null;
  }
}
