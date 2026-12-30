/**
 * ============================================================================
 * LINEOPS DESKTOP: ГЛАВНЫЙ ПРОЦЕСС ELECTRON (MAIN PROCESS)
 * ----------------------------------------------------------------------------
 * Архитектура десктопного слоя LineOps:
 *   1. Управление окном: сохранение и восстановление размера/позиции,
 *      тёмная тема #07090e, нативная интеграция строки заголовка.
 *   2. Глубокие ссылки (Deep links): регистрация протоколов lineproxy:// и
 *      lineops:// в операционной системе, передача ссылок в рендерер.
 *   3. Системный трей (System Tray): контекстное меню, статус LineProxy,
 *      быстрое копирование активного туннеля, сворачивание в трей.
 *   4. Нативные системные уведомления ОС: AOG-тревоги, вызовы бригад, ЧС,
 *      новые сообщения в мессенджере LineTime, изменения статусов ВС.
 *   5. Встроенный узел LineProxy (Embedded Relay): локальный туннель для
 *      прямого защищённого подключения без ограничений CORS.
 *   6. Безопасный IPC-мост с валидацией входных данных.
 * ============================================================================
 */
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, Notification, shell, clipboard, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { EmbeddedLineProxy } = require('./embeddedProxy.cjs');
const { EmbeddedServerGateway } = require('./embeddedServer.cjs');

// Единый экземпляр приложения (Single Instance Lock)
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

// Определение режима стенда / презентации
const isStandMode = process.argv.includes('--stand') || process.argv.includes('--kiosk') || process.env.LINEOPS_STAND === '1';

// Регистрация кастомных схем протоколов
const PROTOCOLS = ['lineproxy', 'lineops'];
function registerProtocols() {
  for (const proto of PROTOCOLS) {
    if (process.defaultApp) {
      if (process.argv.length >= 2) {
        app.setAsDefaultProtocolClient(proto, process.execPath, [path.resolve(process.argv[1])]);
      }
    } else {
      app.setAsDefaultProtocolClient(proto);
    }
  }
}
registerProtocols();

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Tray | null} */
let tray = null;
let isQuitting = false;
let pendingProtocolLink = null;
let activeLineProxyLink = null;
const DEFAULT_REMOTE_URL = 'https://charg3d.ru/lineops/';
let appBaseUrl = DEFAULT_REMOTE_URL;
/** @type {EmbeddedServerGateway | null} */
let gateway = null;

// Инициализация встроенного менеджера LineProxy
const embeddedProxy = new EmbeddedLineProxy(app.isReady() ? app.getPath('userData') : null);

/**
 * Извлечение ссылки deep link из аргументов командной строки.
 */
function extractProtocolLink(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) {
    if (typeof arg === 'string') {
      const trimmed = arg.trim();
      if (trimmed.startsWith('lineproxy://') || trimmed.startsWith('lineops://')) {
        return trimmed;
      }
    }
  }
  return null;
}

// Захват ссылки из аргументов первичного запуска
pendingProtocolLink = extractProtocolLink(process.argv);

/**
 * Передача ссылки протокола в окно рендерера.
 */
function routeProtocolLink(rawLink) {
  if (!rawLink) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();

    if (mainWindow.webContents.isLoading()) {
      pendingProtocolLink = rawLink;
    } else {
      mainWindow.webContents.send('desktop:protocol-link', rawLink);
    }
  } else {
    pendingProtocolLink = rawLink;
  }
}

/**
 * Загрузка сохранённых координат и размеров окна.
 */
function loadWindowState() {
  const defaultState = { width: 1440, height: 900, isMaximized: false };
  try {
    const file = path.join(app.getPath('userData'), 'window-state.json');
    if (!fs.existsSync(file)) return defaultState;
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));

    // Проверяем, попадают ли координаты в текущие дисплеи
    if (typeof state.x === 'number' && typeof state.y === 'number') {
      const displays = screen.getAllDisplays();
      const visible = displays.some(d => {
        const b = d.bounds;
        return state.x >= b.x - 50 &&
               state.x < b.x + b.width &&
               state.y >= b.y - 50 &&
               state.y < b.y + b.height;
      });
      if (!visible) {
        delete state.x;
        delete state.y;
      }
    }
    return { ...defaultState, ...state };
  } catch {
    return defaultState;
  }
}

/**
 * Сохранение координат и состояния окна.
 */
function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const isMaximized = mainWindow.isMaximized();
    const bounds = mainWindow.getNormalBounds ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    const state = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      isMaximized
    };
    const file = path.join(app.getPath('userData'), 'window-state.json');
    fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8');
  } catch (e) {
    console.warn('[Window State] Save failed:', e);
  }
}

/**
 * Получение нативной иконки приложения.
 */
function getAppIcon() {
  const iconInDesktop = path.join(__dirname, 'icon.png');
  const iconInPublic = path.join(__dirname, '../public/favicon-32.png');
  if (fs.existsSync(iconInDesktop)) {
    return nativeImage.createFromPath(iconInDesktop);
  }
  if (fs.existsSync(iconInPublic)) {
    return nativeImage.createFromPath(iconInPublic);
  }
  return nativeImage.createEmpty();
}

/**
 * Создание главного окна приложения.
 */
function createMainWindow() {
  const state = loadWindowState();

  const windowOpts = {
    width: Math.max(960, state.width || 1440),
    height: Math.max(600, state.height || 900),
    minWidth: 960,
    minHeight: 600,
    x: state.x,
    y: state.y,
    title: 'LineOps — Диспетчеризация оперативного ТО ВС',
    backgroundColor: '#07090e',
    show: false,
    autoHideMenuBar: true,
    icon: getAppIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false
    }
  };

  // Настройка темы заголовка окна под платформу
  if (process.platform === 'darwin') {
    windowOpts.titleBarStyle = 'hiddenInset';
    windowOpts.trafficLightPosition = { x: 14, y: 14 };
  } else if (process.platform === 'win32') {
    windowOpts.titleBarOverlay = {
      color: '#07090e',
      symbolColor: '#ececf2',
      height: 32
    };
  }

  if (isStandMode) {
    windowOpts.kiosk = true;
    windowOpts.fullscreen = true;
    windowOpts.autoHideMenuBar = true;
  }

  mainWindow = new BrowserWindow(windowOpts);

  if (state.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  // Дебаунс сохранения состояния окна
  let saveTimer = null;
  const triggerSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveWindowState, 300);
  };
  mainWindow.on('resize', triggerSave);
  mainWindow.on('move', triggerSave);
  mainWindow.on('close', (event) => {
    saveWindowState();
    if (!isQuitting && process.platform === 'darwin') {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Обработка горячих клавиш: Ctrl+R / F5 (перезагрузка), F12 (DevTools), F9 / Ctrl+Shift+Backspace (сброс стенда), F11 (полный экран)
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if ((input.control || input.meta) && input.key.toLowerCase() === 'r') {
      event.preventDefault();
      if (input.shift) {
        mainWindow.webContents.reloadIgnoringCache();
      } else {
        mainWindow.webContents.reload();
      }
    } else if (input.key === 'F5') {
      event.preventDefault();
      mainWindow.webContents.reload();
    } else if (input.key === 'F12') {
      event.preventDefault();
      mainWindow.webContents.toggleDevTools();
    } else if (input.key === 'F9' || ((input.control || input.meta) && input.shift && input.key.toLowerCase() === 'backspace')) {
      event.preventDefault();
      resetStandDemo();
    } else if (input.key === 'F11') {
      event.preventDefault();
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
    }
  });

  // Автоматическое восстановление при сбое загрузки страницы
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) return; // ERR_ABORTED при повторном нажатии Ctrl+R
    console.warn('[LineOps Desktop] Load failed:', errorCode, errorDescription, validatedURL);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
        mainWindow.loadURL(appBaseUrl).catch(() => {});
      }
    }, 1500);
  });

  // Загрузка контента
  loadAppUrl();

  // Доставка deep link после завершения загрузки страницы
  mainWindow.webContents.on('did-finish-load', () => {
    if (pendingProtocolLink) {
      mainWindow.webContents.send('desktop:protocol-link', pendingProtocolLink);
      pendingProtocolLink = null;
    }
  });
}

/**
 * Загрузка URL приложения: по умолчанию боевой сервер https://charg3d.ru/lineops/
 * с автоматическим фолбеком на локальный шлюз/офлайн при отсутствии сети.
 */
async function loadAppUrl() {
  if (!mainWindow) return;

  const envUrl = process.env.LINEOPS_URL || process.env.ELECTRON_START_URL;
  if (envUrl) {
    try {
      appBaseUrl = envUrl;
      await mainWindow.loadURL(envUrl);
      setupApplicationMenu();
      return;
    } catch (e) {
      console.warn('[LineOps Desktop] Failed to load env URL:', envUrl, e);
    }
  }

  // 1. Полноценный запуск встроенного локального шлюза (SPA + SQLite бэкенд + LineProxy)
  if (!gateway) {
    gateway = new EmbeddedServerGateway({
      rootDir: path.resolve(__dirname, '..'),
      userDataPath: app.getPath('userData')
    });
  }

  try {
    appBaseUrl = await gateway.start();
    await mainWindow.loadURL(appBaseUrl);
    setupApplicationMenu();
    return;
  } catch (err) {
    console.warn('[LineOps Desktop] Не удалось поднять локальный шлюз, переход к запасным вариантам:', err);
  }

  // 2. Резервный запуск из статического dist/index.html
  const distIndex = path.join(__dirname, '../dist/index.html');
  if (fs.existsSync(distIndex)) {
    try {
      await mainWindow.loadFile(distIndex);
      setupApplicationMenu();
      return;
    } catch (e) {
      console.warn('[LineOps Desktop] Failed to load dist/index.html:', e);
    }
  }

  // 3. Фолбэк на удалённый боевой сервер
  try {
    appBaseUrl = DEFAULT_REMOTE_URL;
    await mainWindow.loadURL(DEFAULT_REMOTE_URL);
    setupApplicationMenu();
    return;
  } catch (e) {
    console.warn('[LineOps Desktop] Failed to load remote target URL:', DEFAULT_REMOTE_URL, e);
  }

  // 4. Резервная страница заглушки
  const fallbackPath = path.join(__dirname, 'fallback.html');
  if (fs.existsSync(fallbackPath)) {
    await mainWindow.loadFile(fallbackPath);
    setupApplicationMenu();
  }
}

/**
 * Настройка главного меню окна с поддержкой шорткатов.
 */
function setupApplicationMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about', label: 'О программе LineOps' },
        { type: 'separator' },
        { role: 'services', label: 'Службы' },
        { type: 'separator' },
        { role: 'hide', label: 'Скрыть LineOps' },
        { role: 'hideOthers', label: 'Скрыть остальные' },
        { role: 'unhide', label: 'Показать все' },
        { type: 'separator' },
        { role: 'quit', label: 'Завершить LineOps' }
      ]
    }] : []),
    {
      label: 'Файл',
      submenu: [
        {
          label: 'Свернуть в трей',
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            if (mainWindow) mainWindow.hide();
          }
        },
        { type: 'separator' },
        {
          label: 'Выход',
          accelerator: isMac ? 'Cmd+Q' : 'Ctrl+Q',
          click: () => {
            isQuitting = true;
            app.quit();
          }
        }
      ]
    },
    {
      label: 'Правка',
      submenu: [
        { role: 'undo', label: 'Отменить' },
        { role: 'redo', label: 'Повторить' },
        { type: 'separator' },
        { role: 'cut', label: 'Вырезать' },
        { role: 'copy', label: 'Копировать' },
        { role: 'paste', label: 'Вставить' },
        { role: 'selectAll', label: 'Выбрать всё' }
      ]
    },
    {
      label: 'Вид',
      submenu: [
        {
          label: 'Перезагрузить',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            if (mainWindow) mainWindow.webContents.reload();
          }
        },
        {
          label: 'Принудительная перезагрузка',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => {
            if (mainWindow) mainWindow.webContents.reloadIgnoringCache();
          }
        },
        { type: 'separator' },
        {
          label: 'Инструменты разработчика',
          accelerator: 'CmdOrCtrl+Shift+I',
          click: () => {
            if (mainWindow) mainWindow.webContents.toggleDevTools();
          }
        },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Сбросить масштаб' },
        { role: 'zoomIn', label: 'Увеличить' },
        { role: 'zoomOut', label: 'Уменьшить' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Полноэкранный режим' }
      ]
    },
    {
      label: 'Навигация',
      submenu: [
        {
          label: 'Подключиться к боевому серверу (charg3d.ru)',
          click: () => {
            if (mainWindow) {
              appBaseUrl = DEFAULT_REMOTE_URL;
              mainWindow.loadURL(DEFAULT_REMOTE_URL).catch(() => {});
            }
          }
        },
        {
          label: 'Переключиться на локальный автономный шлюз',
          click: () => {
            if (mainWindow && gateway?.gatewayUrl) {
              appBaseUrl = gateway.gatewayUrl;
              mainWindow.loadURL(appBaseUrl).catch(() => {});
            }
          }
        },
        { type: 'separator' },
        {
          label: 'Рабочее место диспетчера',
          accelerator: 'CmdOrCtrl+1',
          click: () => {
            if (mainWindow) mainWindow.loadURL(`${appBaseUrl}#/`);
          }
        },
        {
          label: 'Кабинет начальника смены',
          accelerator: 'CmdOrCtrl+2',
          click: () => {
            if (mainWindow) mainWindow.loadURL(`${appBaseUrl}#/shift-lead`);
          }
        },
        {
          label: 'Интерфейс инженера на перроне',
          accelerator: 'CmdOrCtrl+3',
          click: () => {
            if (mainWindow) mainWindow.loadURL(`${appBaseUrl}#/engineer`);
          }
        }
      ]
    },
    {
      label: 'LineProxy',
      submenu: [
        {
          label: 'Скопировать ссылку подключения (QR/Link)',
          accelerator: 'CmdOrCtrl+L',
          click: () => {
            const link = activeLineProxyLink || embeddedProxy.getStatus().link;
            if (link) {
              clipboard.writeText(link);
              if (Notification.isSupported()) {
                new Notification({
                  title: 'LineProxy',
                  body: 'Ссылка скопирована в буфер обмена',
                  icon: getAppIcon()
                }).show();
              }
            }
          }
        },
        {
          label: 'Запустить / остановить локальный узел',
          click: async () => {
            const status = embeddedProxy.getStatus();
            if (status.running) await embeddedProxy.stop();
            else await embeddedProxy.start();
            updateTrayMenu();
          }
        }
      ]
    },
    {
      label: 'Справка',
      submenu: [
        {
          label: 'Открыть в веб-браузере',
          click: () => {
            if (appBaseUrl) shell.openExternal(appBaseUrl);
          }
        },
        {
          label: 'О программе LineOps',
          click: () => {
            const { dialog } = require('electron');
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'LineOps Desktop',
              message: 'LineOps v1.0.0 — Диспетчеризация оперативного ТО ВС на перроне',
              detail: `Издатель: Фастовец Дмитрий\nДата сборки: 2026-11-10\nЛокальный шлюз: ${appBaseUrl}\nElectron: ${process.versions.electron}\nNode: ${process.versions.node}`,
              icon: getAppIcon()
            });
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

/**
 * Обновление системного трея и контекстного меню.
 */
function updateTrayMenu() {
  if (!tray) return;

  const proxyStatus = embeddedProxy.getStatus();
  const proxyLabel = proxyStatus.running
    ? `LineProxy: Встроенный узел (активен :${proxyStatus.port})`
    : 'LineProxy: Встроенный узел (остановлен)';
  const linkToCopy = activeLineProxyLink || proxyStatus.link;

  const menu = Menu.buildFromTemplate([
    {
      label: 'Открыть LineOps',
      click: () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: proxyLabel,
      enabled: true,
      click: async () => {
        if (proxyStatus.running) {
          await embeddedProxy.stop();
        } else {
          await embeddedProxy.start();
        }
        updateTrayMenu();
      }
    },
    {
      label: 'Скопировать активную ссылку LineProxy',
      enabled: Boolean(linkToCopy),
      click: () => {
        if (linkToCopy) {
          clipboard.writeText(linkToCopy);
          if (Notification.isSupported()) {
            new Notification({
              title: 'LineOps Desktop',
              body: 'Ссылка LineProxy скопирована в буфер обмена',
              icon: getAppIcon()
            }).show();
          }
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Инструменты разработчика',
      click: () => {
        if (mainWindow) mainWindow.webContents.toggleDevTools();
      }
    },
    {
      label: 'Перезагрузить страницу',
      click: () => {
        if (mainWindow) mainWindow.webContents.reload();
      }
    },
    { type: 'separator' },
    {
      label: 'Выход',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setToolTip('LineOps — Диспетчеризация оперативного ТО ВС');
  tray.setContextMenu(menu);
}

/**
 * Создание системного трея.
 */
function createTray() {
  if (tray) return;
  tray = new Tray(getAppIcon());
  updateTrayMenu();

  tray.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
      if (mainWindow.isFocused()) {
        mainWindow.hide();
      } else {
        mainWindow.focus();
      }
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  tray.on('double-click', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ── Безопасные обработчики IPC ───────────────────────────────────────────────

ipcMain.on('desktop:notify', (_event, data) => {
  if (!data || !Notification.isSupported()) return;
  try {
    const notif = new Notification({
      title: String(data.title || 'LineOps'),
      body: String(data.body || ''),
      silent: Boolean(data.silent),
      urgency: data.urgency === 'critical' ? 'critical' : data.urgency === 'low' ? 'low' : 'normal',
      icon: getAppIcon()
    });
    notif.on('click', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
    notif.show();
  } catch (err) {
    console.warn('[LineOps Desktop] Notification error:', err);
  }
});

ipcMain.on('desktop:copy-clipboard', (_event, text) => {
  clipboard.writeText(String(text ?? ''));
});

ipcMain.on('desktop:open-external', (_event, rawUrl) => {
  try {
    const u = new URL(rawUrl);
    if (['http:', 'https:', 'mailto:'].includes(u.protocol)) {
      shell.openExternal(rawUrl);
    }
  } catch (err) {
    console.warn('[LineOps Desktop] Blocked invalid external URL:', rawUrl);
  }
});

ipcMain.on('desktop:window-action', (_event, action) => {
  if (!mainWindow) return;
  switch (action) {
    case 'minimize':
      mainWindow.minimize();
      break;
    case 'maximize':
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      } else {
        mainWindow.maximize();
      }
      break;
    case 'close':
      mainWindow.close();
      break;
    case 'reload':
      mainWindow.webContents.reload();
      break;
    case 'reload-force':
      mainWindow.webContents.reloadIgnoringCache();
      break;
    case 'toggle-fullscreen':
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
      break;
  }
});

ipcMain.on('desktop:switch-url', (_event, target) => {
  if (!mainWindow) return;
  if (target === 'remote') {
    appBaseUrl = DEFAULT_REMOTE_URL;
    mainWindow.loadURL(DEFAULT_REMOTE_URL).catch(() => {});
  } else if (target === 'local' && gateway?.gatewayUrl) {
    appBaseUrl = gateway.gatewayUrl;
    mainWindow.loadURL(appBaseUrl).catch(() => {});
  }
});

/**
 * Мгновенный сброс стенда к эталонному демо-состоянию (Pre-seeded Demo).
 */
async function resetStandDemo() {
  if (!gateway) return { ok: false, error: 'Локальный шлюз не запущен' };
  console.log('[LineOps Desktop] Запрос сброса стенда к исходной демонстрационной точке...');
  try {
    const ok = await gateway.resetToDemo();
    if (ok && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.reloadIgnoringCache();
    }
    return { ok: Boolean(ok) };
  } catch (err) {
    console.warn('[LineOps Desktop] Ошибка сброса стенда:', err);
    return { ok: false, error: err.message };
  }
}

ipcMain.handle('desktop:get-stand-mode', () => {
  return isStandMode;
});

ipcMain.handle('desktop:reset-stand', async () => {
  return await resetStandDemo();
});

ipcMain.handle('desktop:is-maximized', () => {
  return mainWindow ? mainWindow.isMaximized() : false;
});

ipcMain.on('desktop:set-active-link', (_event, link) => {
  if (typeof link === 'string') {
    activeLineProxyLink = link;
    updateTrayMenu();
  }
});

ipcMain.handle('desktop:lineproxy-status', () => {
  return embeddedProxy.getStatus();
});

ipcMain.handle('desktop:lineproxy-start', async (_event, opts) => {
  const res = await embeddedProxy.start(opts);
  updateTrayMenu();
  return res;
});

ipcMain.handle('desktop:lineproxy-stop', async () => {
  const res = await embeddedProxy.stop();
  updateTrayMenu();
  return res;
});

// ── События жизненного цикла приложения ─────────────────────────────────────

// Запуск второго экземпляра с deep link
app.on('second-instance', (_event, commandLine) => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
  const link = extractProtocolLink(commandLine);
  if (link) {
    routeProtocolLink(link);
  }
});

// macOS: открытие deep link через событие ОС
app.on('open-url', (event, url) => {
  event.preventDefault();
  routeProtocolLink(url);
});

app.whenReady().then(async () => {
  // Настройка рабочего каталога для встроенного прокси
  embeddedProxy.userDataPath = app.getPath('userData');
  embeddedProxy.configFile = path.join(app.getPath('userData'), 'lineproxy-embedded.json');
  embeddedProxy.loadConfig();

  createMainWindow();
  createTray();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    } else if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
});

app.on('before-quit', async () => {
  isQuitting = true;
  if (gateway) {
    try { await gateway.stop(); } catch {}
  }
  if (embeddedProxy) {
    try { await embeddedProxy.stop(); } catch {}
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
