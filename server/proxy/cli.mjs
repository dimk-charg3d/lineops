#!/usr/bin/env node
/**
 * LineProxy: узел на VPS. Один файл, без установки зависимостей.
 *
 *   node lineproxy.mjs init --host 203.0.113.7 --upstream http://127.0.0.1:8091/ [--port 8443] [--name "VPS"]
 *   node lineproxy.mjs run                      # запуск (читает lineproxy.json рядом)
 *   node lineproxy.mjs link [имя-ключа] [--raw] # показать ссылку-приглашение и QR (--raw: только ссылка одной строкой)
 *   node lineproxy.mjs newkey "Гостевой телефон"    # ещё один ключ: отдельно от основного, отзывается отдельно
 *   node lineproxy.mjs revoke "Гостевой телефон"    # отозвать ключ (узел перечитает файл при перезапуске)
 *
 * Ссылка-приглашение lineproxy://адрес:порт?k=… добавляется в приложение
 * (Настройки → Серверы): вручную, по QR или из буфера.
 */
import './env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import qrcode from 'qrcode-generator';
import { startRelay } from './relay.mjs';
import { newPsk, pskToText, pskFromText, formatLink } from '../../src/lineproxy/protocol.ts';

const args = process.argv.slice(2);
const cmd = args.shift();

const flag = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const flagAll = name => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]] : []));
const CONFIG = path.resolve(flag('config', 'lineproxy.json'));

const die = msg => { console.error(`Ошибка: ${msg}`); process.exit(1); };
const load = () => {
  if (!fs.existsSync(CONFIG)) die(`нет файла ${CONFIG}. Сначала: node lineproxy.mjs init --host <адрес VPS> --upstream <сервер смены>`);
  return JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
};
const save = cfg => fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });

/** QR в терминале: два ряда модулей в одной строке (полублоки) */
function qrText(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const dark = (r, c) => r >= 0 && r < n && c >= 0 && c < n && qr.isDark(r, c);
  const lines = [];
  for (let r = -1; r < n + 1; r += 2) {
    let line = '';
    for (let c = -1; c < n + 1; c++) {
      const top = dark(r, c), bottom = dark(r + 1, c);
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

const linkOf = (cfg, keyName) => {
  const k = cfg.keys.find(x => x.name === keyName) ?? cfg.keys[0];
  return { k, link: formatLink({ host: cfg.publicHost, port: cfg.publicPort ?? cfg.port, tls: !!cfg.tls, key: pskFromText(k.key), name: cfg.name ?? '' }) };
};

function showInvite(cfg, keyName) {
  // --quiet: ключ не печатается (установка из скрипта, вывод которого не должен нести секрет)
  if (args.includes('--quiet')) { console.log(`Ключ «${linkOf(cfg, keyName).k.name}» создан. Показать: lineproxy link`); return; }
  const { k, link } = linkOf(cfg, keyName);
  console.log(`\nСсылка-приглашение (ключ «${k.name}»):\n\n  ${link}\n`);
  console.log(qrText(link));
  console.log('\nДобавьте её в приложении: Настройки → Серверы → Добавить. Ссылка = пароль к узлу: не публикуйте её.\n');
}

switch (cmd) {
  case 'init': {
    const publicHost = flag('host');
    if (!publicHost) die('укажите публичный адрес узла: --host 203.0.113.7 (или домен)');
    const upstreams = flagAll('upstream');
    if (upstreams.length === 0) die('укажите сервер смены: --upstream http://127.0.0.1:8091/ (можно несколько, по порядку предпочтения)');
    if (fs.existsSync(CONFIG) && !args.includes('--force')) die(`${CONFIG} уже есть; добавьте --force, чтобы пересоздать (старые ключи перестанут работать)`);
    const port = Number(flag('port', 8443));
    const cert = flag('tls-cert'), key = flag('tls-key');
    const cfg = {
      name: flag('name', 'LineProxy'), publicHost, port, host: '0.0.0.0', upstreams,
      ...(cert && key ? { tls: { certFile: cert, keyFile: key } } : {}),
      keys: [{ name: 'основной', key: pskToText(newPsk()) }]
    };
    save(cfg);
    console.log(`Создан ${CONFIG} (права 0600).`);
    showInvite(cfg, 'основной');
    break;
  }
  case 'link': {
    const skip = [flag('config'), flag('host'), flag('port')];
    const name = args.find(a => !a.startsWith('--') && !skip.includes(a) && a !== cmd);
    // --host и --port: ссылка на другой адрес того же узла, например через порт на VPS
    const cfg = { ...load(), ...(flag('host') ? { publicHost: flag('host') } : {}), ...(flag('port') ? { publicPort: Number(flag('port')) } : {}) };
    // --raw: одна строка со ссылкой, чтобы положить её в файл, а не на экран
    if (args.includes('--raw')) console.log(linkOf(cfg, name).link);
    else showInvite(cfg, name);
    break;
  }
  case 'newkey': {
    const name = args[0];
    if (!name) die('укажите имя ключа: newkey "Гостевой телефон"');
    const cfg = load();
    if (cfg.keys.some(k => k.name === name)) die(`ключ «${name}» уже есть`);
    cfg.keys.push({ name, key: pskToText(newPsk()) });
    save(cfg);
    showInvite(cfg, name);
    console.log('Перезапустите узел, чтобы он принял новый ключ.');
    break;
  }
  case 'revoke': {
    const name = args[0];
    const cfg = load();
    if (!cfg.keys.some(k => k.name === name)) die(`нет ключа «${name}»`);
    if (cfg.keys.length === 1) die('нельзя отозвать последний ключ');
    cfg.keys = cfg.keys.filter(k => k.name !== name);
    save(cfg);
    console.log(`Ключ «${name}» отозван. Перезапустите узел: сессии с этим ключом оборвутся.`);
    break;
  }
  case 'run': {
    const cfg = load();
    const log = (level, msg, data) => console.log(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...data }));
    const relay = await startRelay({
      port: cfg.port, host: cfg.host ?? '0.0.0.0',
      keys: cfg.keys.map(k => ({ name: k.name, psk: pskFromText(k.key) })),
      upstreams: cfg.upstreams,
      tls: cfg.tls ? { cert: fs.readFileSync(cfg.tls.certFile), key: fs.readFileSync(cfg.tls.keyFile) } : undefined,
      log
    });
    const stop = async () => { await relay.close(); process.exit(0); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    break;
  }
  default:
    console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter(l => l.startsWith(' *') || l.startsWith('/**')).map(l => l.replace(/^\/?\*+\/?\s?/, '')).join('\n'));
    process.exit(cmd ? 1 : 0);
}
