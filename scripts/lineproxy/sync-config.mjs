#!/usr/bin/env node
/**
 * Обновить конфиг LineProxy при запуске: адрес этой машины и сервер смены.
 * Ноутбук переехал в другую сеть — ссылка и QR должны вести на его новый адрес, а не на адрес первого запуска.
 * Ключи и остальные настройки не меняются.
 *   node scripts/lineproxy/sync-config.mjs <конфиг> <адрес> <upstream>
 */
import fs from 'node:fs';

const [config, host, upstream] = process.argv.slice(2);
if (!config || !host || !upstream) {
  console.error('нужно: <конфиг> <адрес> <upstream>');
  process.exit(2);
}
const cfg = JSON.parse(fs.readFileSync(config, 'utf8'));
const upstreams = [upstream, ...(cfg.upstreams ?? []).filter(u => u !== upstream)];
const changed = cfg.publicHost !== host || JSON.stringify(cfg.upstreams) !== JSON.stringify(upstreams);
if (changed) {
  fs.writeFileSync(config, `${JSON.stringify({ ...cfg, publicHost: host, upstreams }, null, 2)}\n`, { mode: 0o600 });
  console.log(`LineProxy: адрес ${host}, сервер ${upstream}`);
}
