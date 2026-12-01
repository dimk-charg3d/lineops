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

const markerAt = (text, marker) => {
  const at = text.indexOf(marker);
  if (at === -1) throw new Error(`route-inventory: marker "${marker}" not found in docs/go-migration-contract.md`);
  return at;
};
const wsStart = markerAt(contract, '## WebSocket');
const wsEnd = markerAt(contract, 'Коды закрытия');
const wsSection = contract.slice(wsStart, wsEnd);
const inStart = markerAt(wsSection, 'Входящие');
const outStart = markerAt(wsSection, 'Исходящие');
const incoming = wsSection.slice(inStart, outStart);
const outgoing = wsSection.slice(outStart);
const frames = text => [...text.matchAll(/`([a-z_]+)`/g)].map(m => m[1]);
const wsExcludedFrames = new Set(['easter_egg']);
const notNodeFrames = new Set(['sla_breached']);
const ws = unique([
  ...frames(incoming).filter(f => !wsExcludedFrames.has(f) && !notNodeFrames.has(f)).map(f => `WS /ws in:${f}`),
  ...frames(outgoing).filter(f => !wsExcludedFrames.has(f) && !notNodeFrames.has(f)).map(f => `WS /ws out:${f}`),
]);
const wsExcluded = unique([
  ...frames(incoming).filter(f => wsExcludedFrames.has(f)).map(f => `WS /ws in:${f}`),
  ...frames(outgoing).filter(f => wsExcludedFrames.has(f)).map(f => `WS /ws out:${f}`),
]);

process.stdout.write(`${JSON.stringify({ api, v1, ws, wsExcluded }, null, 2)}\n`);
