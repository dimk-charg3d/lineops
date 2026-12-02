/**
 * ============================================================================
 * LINEOPS DESKTOP: ВСТРОЕННЫЙ СЕРВЕР И ПРОКСИ-ШЛЮЗ (EMBEDDED DESKTOP GATEWAY)
 * ----------------------------------------------------------------------------
 * Превращает LineOps Desktop в полноценное автономное приложение:
 *   1. Запускает Go-бэкенд LineOps (bin/lineops-server с SQLite в userData) при
 *      его отсутствии или подключается к уже запущенному экземпляру.
 *   2. Раздаёт статический фронтенд (dist/) по HTTP на 127.0.0.1 с правильными
 *      MIME-типами и SPA-фолбеком на index.html.
 *   3. Проксирует запросы /api/* и сокеты /ws на локальный бэкенд.
 *   4. Гарантирует корректную работу при перезагрузках страницы (Ctrl+R, F5),
 *      работу IndexedDB/localStorage с валидным origin и отсутствие file:// ограничений.
 * ============================================================================
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8'
};

class EmbeddedServerGateway {
  constructor(options = {}) {
    this.rootDir = options.rootDir || path.resolve(__dirname, '..');
    this.distDir = path.join(this.rootDir, 'dist');
    this.userDataPath = options.userDataPath || path.join(this.rootDir, '.lineops-desktop');
    this.serverProcess = null;
    this.gatewayServer = null;
    this.backendPort = options.backendPort || 8787;
    this.gatewayPort = 0; // Назначается динамически ОС
    this.gatewayUrl = null;
    this.isStopping = false;
    this.crashRestarts = [];
    this.logStream = null;
  }

  /**
   * Поиск эталонной базы данных (seed) для автономного офлайн-стенда.
   */
  findSeedDb() {
    const candidates = [
      path.join(this.rootDir, 'server', 'seed', 'stand_demo.db'),
      process.resourcesPath ? path.join(process.resourcesPath, 'app.asar.unpacked', 'server', 'seed', 'stand_demo.db') : null,
      process.resourcesPath ? path.join(process.resourcesPath, 'server', 'seed', 'stand_demo.db') : null
    ].filter(Boolean);

    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  /**
   * Инициализация файлового логгера с автоматической ротацией.
   */
  initLogger() {
    try {
      const logsDir = path.join(this.userDataPath, 'logs');
      fs.mkdirSync(logsDir, { recursive: true });
      const logFile = path.join(logsDir, 'backend.log');

      // Ротация, если файл превышает 10 МБ
      if (fs.existsSync(logFile)) {
        const stat = fs.statSync(logFile);
        if (stat.size > 10 * 1024 * 1024) {
          const oldFile = path.join(logsDir, 'backend.old.log');
          if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);
          fs.renameSync(logFile, oldFile);
        }
      }

      this.logStream = fs.createWriteStream(logFile, { flags: 'a', encoding: 'utf8' });
      this.logStream.write(`\n--- [${new Date().toISOString()}] LineOps Embedded Server Gateway Started ---\n`);
    } catch (e) {
      console.warn('[Desktop Gateway] Не удалось инициализировать файловый лог:', e);
    }
  }

  /**
   * Поиск свободного TCP-порта на 127.0.0.1.
   */
  async findFreePort(preferred = 0) {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', () => {
        if (preferred !== 0) {
          resolve(this.findFreePort(0));
        } else {
          reject(new Error('Не удалось найти свободный TCP порт'));
        }
      });
      srv.listen(preferred, '127.0.0.1', () => {
        const { port } = srv.address();
        srv.close(() => resolve(port));
      });
    });
  }

  /**
   * Проверка доступности бэкенда LineOps.
   */
  async checkBackend(port = this.backendPort) {
    return new Promise((resolve) => {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, { timeout: 1200 }, (res) => {
        resolve(res.statusCode === 200);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
    });
  }

  /**
   * Разрешение пути к Go-бинарнику lineops-server.
   * Фолбэк на Node-сервер отсутствует: без Go-бинарника запуск невозможен.
   * @throws {Error} если бинарник не найден ни в одном из кандидатов.
   */
  resolveBackendExec() {
    const binName = process.platform === 'win32' ? 'lineops-server.exe' : 'lineops-server';
    const binCandidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'app.asar.unpacked', 'bin', binName) : null,
      path.join(this.rootDir, 'bin', binName),
      path.join(this.rootDir, 'engine-go', 'bin', binName),
      process.resourcesPath ? path.join(process.resourcesPath, 'bin', binName) : null,
      process.resourcesPath ? path.join(process.resourcesPath, binName) : null
    ].filter(Boolean);

    // Бинарник внутри app.asar не исполняется ОС — такой путь не годится.
    const isVirtualAsarPath = (p) =>
      p.includes(`${path.sep}app.asar${path.sep}`) && !p.includes(`${path.sep}app.asar.unpacked${path.sep}`);

    for (const b of binCandidates) {
      if (isVirtualAsarPath(b)) continue;
      if (fs.existsSync(b)) {
        // cwd должен быть реальным каталогом: rootDir в упакованном приложении
        // указывает на app.asar (файл), и spawn() с таким cwd падает с ENOTDIR.
        const cwd = path.dirname(b);
        if (isVirtualAsarPath(cwd) || !fs.statSync(cwd).isDirectory()) {
          throw new Error(`Некорректный рабочий каталог Go-бэкенда: ${cwd}`);
        }
        return { cmd: b, args: [], cwd };
      }
    }

    throw new Error(
      `Go-бинарник ${binName} не найден. Ожидался один из путей: ${binCandidates.join(', ')}`
    );
  }

  /**
   * Запуск процесса ядра через супервизор.
   */
  spawnBackendProcess() {
    if (this.isStopping) return;

    const target = this.resolveBackendExec();

    const dbDir = path.join(this.userDataPath, 'data');
    fs.mkdirSync(dbDir, { recursive: true });
    const dbPath = path.join(dbDir, 'lineops.db');

    // 1. Автоматическая инициализация эталонной базы данных (Pre-seeded DB)
    if (!fs.existsSync(dbPath)) {
      const seedDb = this.findSeedDb();
      if (seedDb) {
        try {
          fs.copyFileSync(seedDb, dbPath);
          console.log(`[Desktop Gateway] Скопирована эталонная база демо-стенда: ${seedDb} -> ${dbPath}`);
        } catch (e) {
          console.warn('[Desktop Gateway] Не удалось скопировать seed DB:', e);
        }
      }
    }

    this.initLogger();

    const env = {
      ...process.env,
      NODE_ENV: 'production',
      LINEOPS_PORT: String(this.backendPort),
      LINEOPS_DB: dbPath,
      LINEOPS_OPEN_STAND: '1',
      LINEOPS_LOG_FORMAT: 'pretty',
      LINEOPS_LOG_LEVEL: 'info'
    };

    const proc = spawn(target.cmd, target.args, {
      cwd: target.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    this.serverProcess = proc;

    proc.stdout.on('data', (d) => {
      const text = d.toString();
      if (this.logStream) this.logStream.write(`[BACKEND OUT] ${text}`);
    });

    proc.stderr.on('data', (d) => {
      const text = d.toString();
      if (this.logStream) this.logStream.write(`[BACKEND ERR] ${text}`);
      if (!text.includes('ExperimentalWarning')) {
        console.warn('[Backend Error]', text.trim());
      }
    });

    proc.on('exit', (code, signal) => {
      const msg = `[Desktop Supervisor] Процесс ядра завершился (код: ${code}, сигнал: ${signal})\n`;
      if (this.logStream) this.logStream.write(msg);

      if (this.isStopping) return;

      const now = Date.now();
      this.crashRestarts = this.crashRestarts.filter(t => now - t < 60000);
      this.crashRestarts.push(now);

      if (this.crashRestarts.length <= 5) {
        console.warn(`[Desktop Supervisor] Аварийный перезапуск бэкенда LineOps (попытка ${this.crashRestarts.length}/5)...`);
        setTimeout(() => {
          if (!this.isStopping) {
            try {
              this.spawnBackendProcess();
            } catch (err) {
              console.error('[Desktop Supervisor] Не удалось перезапустить Go-бинарник:', err.message);
            }
          }
        }, 500);
      } else {
        console.error('[Desktop Supervisor] Превышен лимит перезапусков ядра за 60 секунд. Ожидание вмешательства оператора.');
      }
    });
  }

  /**
   * Сброс стенда к эталонному состоянию (Pre-seeded Demo).
   */
  async resetToDemo() {
    const seedDb = this.findSeedDb();
    if (!seedDb) {
      throw new Error('Файл эталонного демо-слепка seed/stand_demo.db не найден');
    }

    const wasStopping = this.isStopping;
    this.isStopping = true;

    if (this.serverProcess) {
      try {
        this.serverProcess.kill('SIGTERM');
      } catch {}
      this.serverProcess = null;
      await new Promise(r => setTimeout(r, 400));
    }

    const dbDir = path.join(this.userDataPath, 'data');
    const dbPath = path.join(dbDir, 'lineops.db');
    for (const suffix of ['', '-wal', '-shm']) {
      const f = dbPath + suffix;
      if (fs.existsSync(f)) {
        try { fs.unlinkSync(f); } catch {}
      }
    }

    fs.copyFileSync(seedDb, dbPath);
    console.log('[Desktop Gateway] Стенд сброшен к эталонному состоянию seed/stand_demo.db');

    this.isStopping = wasStopping;
    this.spawnBackendProcess();

    // Ожидание готовности
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 100));
      if (await this.checkBackend(this.backendPort)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Запуск встроенного Go-процесса LineOps API (bin/lineops-server).
   */
  async startBackendIfNeeded() {
    const isAlive = await this.checkBackend(this.backendPort);
    if (isAlive) {
      console.log(`[Desktop Gateway] Обнаружен работающий бэкенд LineOps на порту ${this.backendPort}`);
      return;
    }

    console.log(`[Desktop Gateway] Запуск встроенного ядра LineOps на порту ${this.backendPort}...`);
    this.spawnBackendProcess();

    // Ожидание готовности
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 100));
      if (await this.checkBackend(this.backendPort)) {
        console.log('[Desktop Gateway] Встроенное ядро LineOps готово к приёму запросов');
        return;
      }
    }
    console.warn('[Desktop Gateway] Таймаут ожидания готовности встроенного бэкенда');
  }

  /**
   * Запуск локального HTTP/WS шлюза (Static + Proxy).
   */
  async start() {
    await this.startBackendIfNeeded();

    this.gatewayPort = await this.findFreePort(8091);
    let distDir = this.distDir;
    if (!fs.existsSync(distDir) && process.resourcesPath) {
      const unpackedDist = path.join(process.resourcesPath, 'app.asar.unpacked', 'dist');
      if (fs.existsSync(unpackedDist)) distDir = unpackedDist;
    }
    const backendPort = this.backendPort;

    this.gatewayServer = http.createServer((req, res) => {
      const parsedUrl = new URL(req.url, `http://127.0.0.1:${this.gatewayPort}`);
      const pathname = decodeURIComponent(parsedUrl.pathname);

      // Проксирование /api/ на бэкенд
      if (pathname.startsWith('/api/') || pathname === '/api' || pathname === '/LineOps.apk') {
        const proxyReq = http.request({
          hostname: '127.0.0.1',
          port: backendPort,
          path: req.url,
          method: req.method,
          headers: {
            ...req.headers,
            host: `127.0.0.1:${backendPort}`,
            'x-forwarded-for': '127.0.0.1',
            'x-forwarded-proto': 'http'
          }
        }, (proxyRes) => {
          res.writeHead(proxyRes.statusCode, proxyRes.headers);
          proxyRes.pipe(res);
        });

        proxyReq.on('error', (err) => {
          res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'bad_gateway', message: err.message }));
        });

        req.pipe(proxyReq);
        return;
      }

      // Отдача статики из dist/
      let filePath = path.join(distDir, pathname === '/' ? 'index.html' : pathname);

      // Защита от выхода за пределы distDir
      if (!filePath.startsWith(distDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      let stat = null;
      try {
        if (fs.existsSync(filePath)) {
          stat = fs.statSync(filePath);
          if (stat.isDirectory()) {
            filePath = path.join(filePath, 'index.html');
            stat = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
          }
        }
      } catch {
        stat = null;
      }

      // SPA Fallback: если путь не найден и это GET-запрос страницы (без расширения или .html)
      if (!stat) {
        filePath = path.join(distDir, 'index.html');
        try {
          stat = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
        } catch {
          stat = null;
        }
      }

      if (!stat) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('LineOps frontend not found. Please build the UI first.\n');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_MAP[ext] || 'application/octet-stream';
      const headers = {
        'content-type': contentType,
        'content-length': String(stat.size),
        'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff'
      };

      res.writeHead(200, headers);
      fs.createReadStream(filePath).pipe(res);
    });

    // Проксирование WebSocket /ws
    this.gatewayServer.on('upgrade', (req, socket, head) => {
      const parsedUrl = new URL(req.url, `http://127.0.0.1:${this.gatewayPort}`);
      if (parsedUrl.pathname.startsWith('/ws')) {
        const proxySocket = net.connect(backendPort, '127.0.0.1', () => {
          proxySocket.write(
            `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n` +
            Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') +
            '\r\n\r\n'
          );
          if (head && head.length > 0) proxySocket.write(head);
          socket.pipe(proxySocket);
          proxySocket.pipe(socket);
        });

        proxySocket.on('error', () => {
          try { socket.destroy(); } catch {}
        });
        socket.on('error', () => {
          try { proxySocket.destroy(); } catch {}
        });
      } else {
        socket.destroy();
      }
    });

    return new Promise((resolve, reject) => {
      this.gatewayServer.listen(this.gatewayPort, '127.0.0.1', () => {
        this.gatewayUrl = `http://127.0.0.1:${this.gatewayPort}/`;
        console.log(`[Desktop Gateway] Запущен локальный шлюз: ${this.gatewayUrl}`);
        resolve(this.gatewayUrl);
      });
      this.gatewayServer.on('error', reject);
    });
  }

  /**
   * Остановка шлюза и встроенного сервера.
   */
  async stop() {
    if (this.isStopping) return;
    this.isStopping = true;

    if (this.gatewayServer) {
      try {
        this.gatewayServer.close();
      } catch {}
      this.gatewayServer = null;
    }

    if (this.serverProcess) {
      const proc = this.serverProcess;
      this.serverProcess = null;
      try {
        proc.kill('SIGTERM');
      } catch {}
      setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
      }, 1500);
    }

    if (this.logStream) {
      try {
        this.logStream.end(`--- [${new Date().toISOString()}] LineOps Embedded Server Gateway Stopped ---\n`);
      } catch {}
      this.logStream = null;
    }
  }
}

module.exports = { EmbeddedServerGateway };
