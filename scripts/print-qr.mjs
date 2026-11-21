#!/usr/bin/env node
/**
 * Вывод ASCII QR-кода и ссылок подключения для мобильных устройств в локальной сети.
 * Запуск:
 *   node scripts/print-qr.mjs [--port 8080] [--api-port 8787] [--room DEMO] [--pin demo] [--host 192.168.1.5]
 */
import os from 'node:os';
import qrcode from 'qrcode-generator';

function parseArgs() {
  const args = process.argv.slice(2);
  const opts = {
    port: process.env.PORT || '8080',
    apiPort: process.env.LINEOPS_PORT || '8787',
    room: process.env.LINEOPS_ROOM || 'DEMO',
    pin: process.env.LINEOPS_ENGINEER_PIN || 'demo',
    host: process.env.LINEPROXY_HOST || process.env.HOST || ''
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--port' && args[i + 1]) opts.port = args[++i];
    else if (a === '--api-port' && args[i + 1]) opts.apiPort = args[++i];
    else if (a === '--room' && args[i + 1]) opts.room = args[++i];
    else if (a === '--pin' && args[i + 1]) opts.pin = args[++i];
    else if (a === '--host' && args[i + 1]) opts.host = args[++i];
    else if (a.startsWith('--port=')) opts.port = a.split('=')[1];
    else if (a.startsWith('--api-port=')) opts.apiPort = a.split('=')[1];
    else if (a.startsWith('--room=')) opts.room = a.split('=')[1];
    else if (a.startsWith('--pin=')) opts.pin = a.split('=')[1];
    else if (a.startsWith('--host=')) opts.host = a.split('=')[1];
  }
  return opts;
}

function detectLanIp() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    if (/^(docker|br-|veth|virbr|tun|tap|wg|ppp|zt|tailscale)/i.test(name)) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        if (/^(198\.1[89]\.)/.test(net.address)) continue;
        candidates.push(net.address);
      }
    }
  }
  const preferred = candidates.find(ip => /^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(ip));
  return preferred || candidates[0] || '127.0.0.1';
}

function generateAsciiQr(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const dark = (r, c) => r >= 0 && r < n && c >= 0 && c < n && qr.isDark(r, c);
  const lines = [];
  const pad = ' ';
  for (let r = -1; r < n + 1; r += 2) {
    let line = '\x1b[47m\x1b[30m' + pad;
    for (let c = -1; c < n + 1; c++) {
      const top = dark(r, c);
      const bottom = dark(r + 1, c);
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    line += pad + '\x1b[0m';
    lines.push(line);
  }
  return lines.join('\n');
}

const opts = parseArgs();
const lanHost = opts.host || detectLanIp();
const mobileUrl = `http://${lanHost}:${opts.port}/#/engineer?room=${encodeURIComponent(opts.room)}&pin=${encodeURIComponent(opts.pin)}`;
const apkUrl = `http://${lanHost}:${opts.port}/LineOps.apk`;
const deskUrl = `http://${lanHost}:${opts.port}/`;

if (process.argv.includes('--qr-only')) {
  console.log(generateAsciiQr(mobileUrl));
  process.exit(0);
}

console.log('\n\x1b[1;36m[LineOps] Мобильное подключение инженера по локальной сети:\x1b[0m');
console.log(`\x1b[1m  LAN IP:         \x1b[32m${lanHost}\x1b[0m`);
console.log(`\x1b[1m  Инженер (URL):  \x1b[34m${mobileUrl}\x1b[0m`);
console.log(`\x1b[1m  Смена:          \x1b[33m${opts.room}\x1b[0m   \x1b[1mPIN: \x1b[33m${opts.pin}\x1b[0m`);
console.log(`\x1b[1m  APK (Android):  \x1b[34m${apkUrl}\x1b[0m (прямое скачивание в 1 клик)`);
console.log(`\x1b[1m  Диспетчерская:  \x1b[34m${deskUrl}\x1b[0m\n`);
console.log('  \x1b[2mОтсканируйте QR-код камерой смартфона для входа в смену:\x1b[0m\n');
console.log(generateAsciiQr(mobileUrl));
console.log('');
