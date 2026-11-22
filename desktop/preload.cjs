/**
 * ============================================================================
 * LINEOPS DESKTOP PRELOAD SCRIPT
 * ----------------------------------------------------------------------------
 * Безопасный мост (contextBridge) между главным процессом Electron и интерфейсом.
 * Предоставляет изолированное API window.lineopsDesktop без утечки Node.js.
 * ============================================================================
 */
const { contextBridge, ipcRenderer } = require('electron');

const desktopApi = {
  isDesktop: true,
  isAppImage: Boolean(process.env.APPIMAGE),
  platform: process.platform,
  version: process.env.npm_package_version || '1.0.0',

  /**
   * Подписка на ссылки глубокой интеграции (lineproxy://... и lineops://...).
   * Возвращает функцию отписки.
   */
  onProtocolLink: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, link) => {
      try {
        callback(link);
      } catch (err) {
        console.error('[lineopsDesktop] Error in protocol link handler:', err);
      }
    };
    ipcRenderer.on('desktop:protocol-link', handler);
    return () => {
      ipcRenderer.removeListener('desktop:protocol-link', handler);
    };
  },

  /**
   * Отправка нативного системного уведомления ОС.
   */
  sendNotification: (opts) => {
    if (!opts || typeof opts !== 'object') return;
    ipcRenderer.send('desktop:notify', {
      title: String(opts.title || 'LineOps'),
      body: String(opts.body || ''),
      silent: Boolean(opts.silent),
      urgency: opts.urgency || 'normal'
    });
  },

  /**
   * Получение статуса встроенного узла LineProxy.
   */
  getLineProxyStatus: () => ipcRenderer.invoke('desktop:lineproxy-status'),

  /**
   * Запуск встроенного узла LineProxy.
   */
  startLineProxy: (opts) => ipcRenderer.invoke('desktop:lineproxy-start', opts || {}),

  /**
   * Остановка встроенного узла LineProxy.
   */
  stopLineProxy: () => ipcRenderer.invoke('desktop:lineproxy-stop'),

  /**
   * Установка активной ссылки LineProxy в трей приложения.
   */
  setActiveLineProxyLink: (link) => {
    if (typeof link === 'string') {
      ipcRenderer.send('desktop:set-active-link', link);
    }
  },

  /**
   * Копирование текста в системный буфер обмена.
   */
  copyToClipboard: (text) => {
    ipcRenderer.send('desktop:copy-clipboard', String(text ?? ''));
  },

  /**
   * Безопасное открытие внешней ссылки в стандартном браузере ОС.
   */
  openExternal: (url) => {
    if (typeof url === 'string') {
      ipcRenderer.send('desktop:open-external', url);
    }
  },

  /**
   * Управление окном приложения.
   */
  minimize: () => ipcRenderer.send('desktop:window-action', 'minimize'),
  maximize: () => ipcRenderer.send('desktop:window-action', 'maximize'),
  close: () => ipcRenderer.send('desktop:window-action', 'close'),
  isMaximized: () => ipcRenderer.invoke('desktop:is-maximized'),
  reload: (ignoreCache = false) => ipcRenderer.send('desktop:window-action', ignoreCache ? 'reload-force' : 'reload'),
  toggleFullscreen: () => ipcRenderer.send('desktop:window-action', 'toggle-fullscreen'),
  switchUrl: (target) => ipcRenderer.send('desktop:switch-url', target),
  isStandMode: () => ipcRenderer.invoke('desktop:get-stand-mode'),
  resetStand: () => ipcRenderer.invoke('desktop:reset-stand')
};

contextBridge.exposeInMainWorld('lineopsDesktop', desktopApi);
