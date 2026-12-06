#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = rel => readFileSync(resolve(root, rel), 'utf8');

const appSrc = read('server/app.mjs');
const apiSrc = read('server/integration/api.mjs');
const contract = read('docs/go-migration-contract.md');

const unique = list => [...new Set(list)].sort();

const api = unique([...appSrc.matchAll(/method:\s*'([A-Z]+)',\s*path:\s*'(\/api\/[^']*)'/g)]
  .map(m => `${m[1]} ${m[2]}`));

const v1 = unique([...apiSrc.matchAll(/R\(\s*'([A-Z]+)',\s*'(\/api\/v1\/[^']*)'/g)]
  .map(m => `${m[1]} ${m[2]}`));

const wsSection = contract.slice(contract.indexOf('## WebSocket'), contract.indexOf('Коды закрытия'));
const incoming = wsSection.slice(wsSection.indexOf('Входящие'), wsSection.indexOf('Исходящие'));
const outgoing = wsSection.slice(wsSection.indexOf('Исходящие'));
const frames = text => [...text.matchAll(/`([a-z_]+)`/g)].map(m => m[1]);
const notPorted = new Set(['easter_egg', 'sla_breached']);
const ws = unique([
  ...frames(incoming).filter(f => !notPorted.has(f)).map(f => `WS /ws in:${f}`),
  ...frames(outgoing).filter(f => !notPorted.has(f)).map(f => `WS /ws out:${f}`),
]);

process.stdout.write(`${JSON.stringify({ api, v1, ws }, null, 2)}\n`);
