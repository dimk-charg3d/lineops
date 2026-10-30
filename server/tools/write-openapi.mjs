/**
 * Копия спецификации API для документации: node server/tools/write-openapi.mjs
 * (npm run docs:openapi). Источник — server/openapi.mjs; сервер отдаёт её же
 * на /api/openapi.json.
 */
import { writeFileSync } from 'node:fs';
import { openapiSpec } from '../openapi.mjs';

const out = new URL('../../docs/tech/openapi.json', import.meta.url);
writeFileSync(out, JSON.stringify(openapiSpec, null, 2) + '\n');
console.log(`записано: docs/tech/openapi.json, путей: ${Object.keys(openapiSpec.paths).length}`);
