#!/usr/bin/env node
/**
 * Обновить конфиг LineProxy при запуске: адрес этой машины и сервер смены.
 * Ноутбук переехал в другую сеть — ссылка и QR должны вести на его новый адрес, а не на адрес первого запуска.
 * Сервер в списке один: это локальный запуск, остатки прошлых режимов (Docker, другой порт) туннелю только мешают.
 * Ключи и остальные настройки не меняются.
 *   node scripts/lineproxy/sync-config.mjs <конфиг> <адрес> <upstream> [порт]
 */
import fs from 'node:fs';

const [config, host, upstream, port] = process.argv.slice(2);
if (!config || !host || !upstream) {
  console.error('нужно: <конфиг> <адрес> <upstream>');
  process.exit(2);
}
const cfg = JSON.parse(fs.readFileSync(config, 'utf8'));
const next = { ...cfg, publicHost: host, upstreams: [upstream], ...(port ? { port: Number(port) } : {}) };
if (JSON.stringify(next) !== JSON.stringify(cfg)) {
  fs.writeFileSync(config, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  console.log(`LineProxy: адрес ${host}, сервер ${upstream}`);
}
