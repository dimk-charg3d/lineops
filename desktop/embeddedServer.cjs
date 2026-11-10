/**
 * ============================================================================
 * LINEOPS DESKTOP: ВСТРОЕННЫЙ СЕРВЕР И ПРОКСИ-ШЛЮЗ (EMBEDDED DESKTOP GATEWAY)
 * ----------------------------------------------------------------------------
 * Превращает LineOps Desktop в полноценное автономное приложение:
 *   1. Запускает бэкенд LineOps (server/index.mjs с SQLite в userData) при его
 *      отсутствии или подключается к уже запущенному экземпляру.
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
   * Запуск встроенного процесса LineOps API (server/index.mjs).
   */
  async startBackendIfNeeded() {
    const isAlive = await this.checkBackend(this.backendPort);
    if (isAlive) {
      console.log(`[Desktop Gateway] Обнаружен работающий бэкенд LineOps на порту ${this.backendPort}`);
      return;
    }

    let serverScript = path.join(this.rootDir, 'server/index.mjs');
    if (!fs.existsSync(serverScript) && process.resourcesPath) {
      const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'server', 'index.mjs');
      if (fs.existsSync(unpacked)) {
        serverScript = unpacked;
      }
    }
    if (!fs.existsSync(serverScript)) {
      console.warn('[Desktop Gateway] server/index.mjs не найден, пропуск запуска бэкенда');
      return;
    }

    const dbDir = path.join(this.userDataPath, 'data');
    fs.mkdirSync(dbDir, { recursive: true });
    const dbPath = path.join(dbDir, 'lineops.db');

    console.log(`[Desktop Gateway] Запуск встроенного ядра LineOps на порту ${this.backendPort}...`);
    const env = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      LINEOPS_PORT: String(this.backendPort),
      LINEOPS_DB: dbPath,
      LINEOPS_OPEN_STAND: '1',
      LINEOPS_LOG_FORMAT: 'pretty',
      LINEOPS_LOG_LEVEL: 'warn'
    };

    const nodeExec = process.execPath;
    this.serverProcess = spawn(nodeExec, [serverScript], {
      cwd: path.dirname(path.dirname(serverScript)),
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    this.serverProcess.stderr.on('data', (d) => {
      const s = d.toString();
      if (!s.includes('ExperimentalWarning')) console.warn('[Backend Error]', s.trim());
    });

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
      try {
        this.serverProcess.kill('SIGTERM');
      } catch {}
      this.serverProcess = null;
    }
  }
}

module.exports = { EmbeddedServerGateway };
