#!/usr/bin/env node
/**
 * CI and deploy parity guard for the Go production server (LineOps task 17).
 *
 * The Go server replaced server/index.mjs in production. This check fails when
 * CI silently drifts back to the engine-only build, when the race detector is
 * dropped, or when a production image starts the old Node process again.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = rel => readFileSync(resolve(root, rel), 'utf8');

const failures = [];
const check = (name, ok, detail = '') => {
  if (!ok) failures.push(detail ? `${name}: ${detail}` : name);
};

// --- CI: the go job must build the production server, not only the engine ----
const workflow = read('.github/workflows/images.yml');
const jobSection = (name, next) => {
  const start = workflow.indexOf(`\n  ${name}:`);
  if (start === -1) throw new Error(`check-ci: job "${name}" not found in .github/workflows/images.yml`);
  const end = next ? workflow.indexOf(`\n  ${next}:`, start + 1) : -1;
  return workflow.slice(start, end === -1 ? undefined : end);
};
const goJob = jobSection('go', 'images');

check('ci: go job missing', goJob.length > 0);
check('ci: go job builds ./cmd/lineops-server', goJob.includes('./cmd/lineops-server'),
  'add CGO_ENABLED=0 go build ... ./cmd/lineops-server');
check('ci: go job still builds ./cmd/lineops-engine', goJob.includes('./cmd/lineops-engine'),
  'the engine is a separate artifact and must keep building');
check('ci: go job runs go test -race', /go test\s+-race\b/.test(goJob),
  'race detector is required for the Go server');

// --- Production images must not fall back to the Node server ----------------
const productionFiles = [
  'Dockerfile',
  'docker-compose.yml',
  'deploy/docker-compose.prod.yml',
];
for (const file of productionFiles) {
  const text = read(file);
  check(`${file}: runs node server/index.mjs`, !/node\s+server\/index\.mjs/.test(text));
}
check('.github/workflows/images.yml: builds a Node server image',
  !/node\s+server\/index\.mjs/.test(workflow));

// --- Dockerfile api stage: Go binary, version args and a health probe -------
const dockerfile = read('Dockerfile');
const apiStart = dockerfile.indexOf(' AS api');
const apiEnd = dockerfile.indexOf('\n# ──', apiStart + 1);
const apiStage = apiStart === -1 ? '' : dockerfile.slice(apiStart, apiEnd === -1 ? undefined : apiEnd);

check('Dockerfile: api stage missing', apiStage.length > 0);
check('Dockerfile: api stage builds ./cmd/lineops-server',
  dockerfile.includes('./cmd/lineops-server'));
check('Dockerfile: api stage CMD is lineops-server',
  /CMD\s+\[\s*"lineops-server"\s*\]/.test(apiStage));
check('Dockerfile: api stage wires LINEOPS_VERSION to the process',
  /ENV\b[^\n]*LINEOPS_VERSION/.test(apiStage),
  'RuntimeConfig reads LINEOPS_VERSION from the environment');
check('Dockerfile: api stage wires LINEOPS_BUILT_AT to the process',
  /ENV\b[^\n]*LINEOPS_BUILT_AT/.test(apiStage));
check('Dockerfile: api stage has a healthcheck',
  /HEALTHCHECK\b[^\n]*healthz/.test(apiStage));

// --- Compose: both dev and prod must probe the Go API -----------------------
const devCompose = read('docker-compose.yml');
const prodCompose = read('deploy/docker-compose.prod.yml');
const apiService = text => {
  const lines = text.split('\n');
  const start = lines.findIndex(line => line.trimEnd() === '  api:');
  if (start === -1) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  [a-zA-Z0-9_-]+:$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
};
for (const [file, text] of [['docker-compose.yml', devCompose], ['deploy/docker-compose.prod.yml', prodCompose]]) {
  const api = apiService(text);
  check(`${file}: api service missing`, api.length > 0);
  check(`${file}: api service has no healthcheck`, /healthcheck:/.test(api));
  check(`${file}: api healthcheck does not hit /healthz`, /\/healthz/.test(api));
}

if (failures.length) {
  console.error('check-ci: FAIL');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log('check-ci: OK — CI builds the Go server and production images probe /healthz');
