#!/usr/bin/env node
/**
 * Комплексная проверка здоровья всех локальных сервисов LineOps.
 * Запуск: node scripts/check-health.mjs [--port 8080] [--api-port 8787]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUN_DIR = path.join(ROOT, '.lineops-run');

function parseArgs() {
  const args = process.argv.slice(2);
  let port = process.env.PORT;
  let apiPort = process.env.LINEOPS_PORT || '8787';

  // Попробуем прочитать сохраненный порт из .lineops-run/web.port
  if (!port && fs.existsSync(path.join(RUN_DIR, 'web.port'))) {
    port = fs.readFileSync(path.join(RUN_DIR, 'web.port'), 'utf8').trim();
  }
  if (!port) port = '8080';

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--port' && args[i + 1]) port = args[++i];
    else if (a === '--api-port' && args[i + 1]) apiPort = args[++i];
    else if (a.startsWith('--port=')) port = a.split('=')[1];
    else if (a.startsWith('--api-port=')) apiPort = a.split('=')[1];
  }
  return { port: Number(port), apiPort: Number(apiPort) };
}

const { port, apiPort } = parseArgs();

function ok(msg, detail = '') {
  console.log(`  \x1b[32m✔\x1b[0m \x1b[1m${msg}\x1b[0m ${detail ? '\x1b[2m(' + detail + ')\x1b[0m' : ''}`);
}

function fail(msg, err = '') {
  console.log(`  \x1b[31m✖\x1b[0m \x1b[1;31m${msg}\x1b[0m ${err ? '\x1b[31m[' + err + ']\x1b[0m' : ''}`);
}

let allOk = true;

async function checkHttp(url, name, validate) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) {
      fail(name, `HTTP status ${res.status}`);
      allOk = false;
      return null;
    }
    if (validate) {
      const v = await validate(res);
      if (!v.ok) {
        fail(name, v.error);
        allOk = false;
        return null;
      }
      ok(name, v.detail);
      return res;
    }
    ok(name, `HTTP ${res.status}`);
    return res;
  } catch (e) {
    fail(name, e.message || String(e));
    allOk = false;
    return null;
  }
}

async function checkWs(url, name) {
  return new Promise(resolve => {
    let settled = false;
    const ws = new WebSocket(url, { timeout: 3000 });
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { ws.terminate(); } catch {}
        fail(name, 'таймаут ожидания WS');
        allOk = false;
        resolve(false);
      }
    }, 3500);

    ws.on('open', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        ok(name, 'handshake успешен');
        try { ws.close(); } catch {}
        resolve(true);
      }
    });

    ws.on('error', err => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        fail(name, err.message || String(err));
        allOk = false;
        resolve(false);
      }
    });
  });
}

function checkProcess(pidFile, name) {
  const file = path.join(RUN_DIR, pidFile);
  if (!fs.existsSync(file)) {
    fail(name, `нет PID файла ${pidFile}`);
    allOk = false;
    return;
  }
  const pid = Number(fs.readFileSync(file, 'utf8').trim());
  if (!pid || isNaN(pid)) {
    fail(name, `некорректный PID в ${pidFile}`);
    allOk = false;
    return;
  }
  try {
    process.kill(pid, 0);
    ok(name, `PID ${pid} активен`);
  } catch {
    fail(name, `процесс PID ${pid} не отвечает`);
    allOk = false;
  }
}

console.log(`\n\x1b[1;34m[LineOps] Проверка состояния локальных сервисов:\x1b[0m\n`);

// 1. Процессы
console.log('\x1b[1m1. Статус процессов (.lineops-run):\x1b[0m');
checkProcess('server.pid', 'Сервер смены (backend)');
checkProcess('web.pid', 'Веб-клиент (frontend)');
if (fs.existsSync(path.join(RUN_DIR, 'lineproxy.pid'))) {
  checkProcess('lineproxy.pid', 'Узел LineProxy');
}
if (fs.existsSync(path.join(RUN_DIR, 'stt.pid'))) {
  checkProcess('stt.pid', 'Локальный Whisper STT');
}

// 2. HTTP API
console.log('\n\x1b[1m2. Backend API (порт ' + apiPort + '):\x1b[0m');
await checkHttp(`http://127.0.0.1:${apiPort}/api/health`, 'API Health (/api/health)', async res => {
  const json = await res.json();
  if (!json.ok) return { ok: false, error: 'JSON ok !== true' };
  const roomsCount = typeof json.rooms === 'number' ? json.rooms : Array.isArray(json.rooms) ? json.rooms.length : 0;
  return { ok: true, detail: `версия: ${json.version}, активных смен: ${roomsCount}` };
});

await checkHttp(`http://127.0.0.1:${apiPort}/healthz`, 'Liveness probe (/healthz)', async res => {
  const txt = await res.text();
  return txt.includes('ok') ? { ok: true, detail: 'ok' } : { ok: false, error: 'неверный ответ' };
});

// 3. Web frontend
console.log('\n\x1b[1m3. Web Frontend (порт ' + port + '):\x1b[0m');
await checkHttp(`http://127.0.0.1:${port}/`, 'Веб-интерфейс (/)', async res => {
  const html = await res.text();
  return html.includes('LineOps') || html.includes('root') ? { ok: true, detail: `${html.length} байт` } : { ok: false, error: 'нет разметки LineOps' };
});

// 4. Раздача APK
console.log('\n\x1b[1m4. Раздача Android APK:\x1b[0m');
const validateApk = async res => {
  const buf = await res.arrayBuffer();
  const len = buf.byteLength;
  const type = res.headers.get('content-type') || 'application/vnd.android.package-archive';
  if (len < 500000) return { ok: false, error: `размер APK подозрительно мал: ${len} байт` };
  return { ok: true, detail: `${(len / 1024 / 1024).toFixed(2)} МБ, ${type}` };
};

await checkHttp(`http://127.0.0.1:${port}/LineOps.apk`, `Web: http://127.0.0.1:${port}/LineOps.apk`, validateApk);
await checkHttp(`http://127.0.0.1:${apiPort}/LineOps.apk`, `Backend: http://127.0.0.1:${apiPort}/LineOps.apk`, validateApk);

// 5. WebSocket
console.log('\n\x1b[1m5. WebSocket транспорт:\x1b[0m');
await checkWs(`ws://127.0.0.1:${apiPort}/ws`, `WS: ws://127.0.0.1:${apiPort}/ws`);

console.log('');
if (allOk) {
  console.log('\x1b[1;32m[LineOps] Все сервисы проверены и работают исправно (100% HEALTHY).\x1b[0m\n');
  process.exit(0);
} else {
  console.log('\x1b[1;31m[LineOps] Обнаружены неполадки в работе сервисов. См. логи в .lineops-run/\x1b[0m\n');
  process.exit(1);
}
