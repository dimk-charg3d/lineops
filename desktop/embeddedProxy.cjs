/**
 * ============================================================================
 * LINEOPS DESKTOP: ВСТРОЕННЫЙ УЗЕЛ LINEPROXY (EMBEDDED RELAY)
 * ----------------------------------------------------------------------------
 * Позволяет запускать локальный промежуточный узел LineProxy прямо внутри
 * десктопного приложения Electron без необходимости разворачивать внешний сервер.
 * Предоставляет защищённое соединение, шифрованный туннель и обход ограничений CORS.
 * ============================================================================
 */
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { pathToFileURL } = require('node:url');

class EmbeddedLineProxy {
  constructor(userDataPath) {
    this.userDataPath = userDataPath || path.resolve(__dirname, '..');
    this.configFile = path.join(this.userDataPath, 'lineproxy-embedded.json');
    this.running = false;
    this.relayInstance = null;
    this.port = 8445;
    this.host = '127.0.0.1';
    this.upstreams = ['http://127.0.0.1:8091/'];
    this.keyText = null;
    this.link = null;
    this.error = null;
    this.loadConfig();
  }

  loadConfig() {
    try {
      if (fs.existsSync(this.configFile)) {
        const raw = fs.readFileSync(this.configFile, 'utf8');
        const data = JSON.parse(raw);
        if (data.port) this.port = Number(data.port) || 8445;
        if (data.host) this.host = data.host;
        if (Array.isArray(data.upstreams) && data.upstreams.length > 0) this.upstreams = data.upstreams;
        if (typeof data.keyText === 'string') this.keyText = data.keyText;
      }
    } catch (e) {
      console.warn('[EmbeddedLineProxy] Failed to load config:', e);
    }
  }

  saveConfig() {
    try {
      const data = {
        port: this.port,
        host: this.host,
        upstreams: this.upstreams,
        keyText: this.keyText
      };
      fs.writeFileSync(this.configFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
    } catch (e) {
      console.warn('[EmbeddedLineProxy] Failed to save config:', e);
    }
  }

  getStatus() {
    return {
      running: this.running,
      port: this.port,
      host: this.host,
      link: this.link,
      upstreams: this.upstreams,
      error: this.error
    };
  }

  async start(opts = {}) {
    if (this.running) {
      return { ok: true, status: this.getStatus() };
    }

    if (opts.port) this.port = Number(opts.port);
    if (opts.host) this.host = opts.host;
    if (opts.upstream) this.upstreams = [opts.upstream];
    if (Array.isArray(opts.upstreams)) this.upstreams = opts.upstreams;

    this.error = null;

    try {
      // Подключаем модули протокола и узла
      let protocolMod;
      const localRelayPath = path.resolve(__dirname, 'lineproxy-relay.mjs');
      const protocolTsPath = path.resolve(__dirname, '../src/lineproxy/protocol.ts');
      const distProxyPath = path.resolve(__dirname, '../dist-proxy/lineproxy.mjs');

      if (fs.existsSync(localRelayPath)) {
        protocolMod = await import(pathToFileURL(localRelayPath).href);
      } else if (fs.existsSync(protocolTsPath)) {
        protocolMod = await import(pathToFileURL(protocolTsPath).href);
      } else if (fs.existsSync(distProxyPath)) {
        protocolMod = await import(pathToFileURL(distProxyPath).href);
      } else {
        throw new Error('Модуль LineProxy протокола не найден');
      }

      const { newPsk, pskToText, pskFromText, formatLink } = protocolMod;

      let pskBytes;
      if (this.keyText) {
        try {
          pskBytes = pskFromText(this.keyText);
        } catch {
          pskBytes = newPsk();
          this.keyText = pskToText(pskBytes);
        }
      } else {
        pskBytes = newPsk();
        this.keyText = pskToText(pskBytes);
      }

      this.link = formatLink({
        host: this.host,
        port: this.port,
        tls: false,
        key: pskBytes,
        name: 'LineOps Desktop'
      });

      let startRelayFn;
      if (fs.existsSync(localRelayPath)) {
        const localMod = await import(pathToFileURL(localRelayPath).href);
        startRelayFn = localMod.startRelay;
      } else if (fs.existsSync(path.resolve(__dirname, '../server/proxy/relay.mjs'))) {
        const relayMod = await import(pathToFileURL(path.resolve(__dirname, '../server/proxy/relay.mjs')).href);
        startRelayFn = relayMod.startRelay;
      } else if (fs.existsSync(distProxyPath)) {
        const distMod = await import(pathToFileURL(distProxyPath).href);
        startRelayFn = distMod.startRelay;
      }

      if (typeof startRelayFn !== 'function') {
        throw new Error('Функция startRelay не найдена');
      }

      this.relayInstance = await startRelayFn({
        port: this.port,
        host: this.host,
        keys: [{ name: 'LineOps Desktop', psk: pskBytes }],
        upstreams: this.upstreams,
        log: (level, msg, data) => {
          if (level === 'error') {
            console.error('[LineProxy Relay Error]', msg, data || '');
          }
        }
      });

      this.running = true;
      this.saveConfig();
      return { ok: true, status: this.getStatus() };
    } catch (err) {
      this.running = false;
      this.relayInstance = null;
      this.error = err instanceof Error ? err.message : String(err);
      console.warn('[EmbeddedLineProxy] Start failed:', this.error);
      return { ok: false, error: this.error, status: this.getStatus() };
    }
  }

  async stop() {
    if (!this.running && !this.relayInstance) {
      return { ok: true, status: this.getStatus() };
    }
    try {
      if (this.relayInstance && typeof this.relayInstance.close === 'function') {
        await this.relayInstance.close();
      }
    } catch (e) {
      console.warn('[EmbeddedLineProxy] Stop error:', e);
    } finally {
      this.running = false;
      this.relayInstance = null;
    }
    return { ok: true, status: this.getStatus() };
  }

  /**
   * Нативный fetch без CORS-ограничений браузера.
   * Полезен при прямом обращении к сетевым эндпоинтам.
   */
  async nativeFetch(targetUrl, options = {}) {
    return new Promise((resolve, reject) => {
      try {
        const u = new URL(targetUrl);
        const isHttps = u.protocol === 'https:';
        const client = isHttps ? https : http;

        const req = client.request(u, {
          method: options.method || 'GET',
          headers: options.headers || {},
          timeout: options.timeout || 10000
        }, (res) => {
          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            resolve({
              ok: res.statusCode >= 200 && res.statusCode < 300,
              status: res.statusCode,
              headers: res.headers,
              body
            });
          });
        });

        req.on('error', err => reject(err));
        req.on('timeout', () => {
          req.destroy(new Error('Request timed out'));
        });

        if (options.body) {
          req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
        }
        req.end();
      } catch (err) {
        reject(err);
      }
    });
  }
}

module.exports = {
  EmbeddedLineProxy
};
