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
const read = rel => readFileSync(resolve(root, rel), 'utf8').replace(/\r\n/g, '\n');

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
const goJob = jobSection('go', 'differential');

// Collect the actual commands of every `run:` step. A YAML comment that merely
// mentions `go build ./cmd/lineops-server` must not satisfy the guard, so the
// assertions below look only at what CI would execute (shell comments stripped).
const stripShellComment = line => line.replace(/(^|\s)#.*$/, '');
const runCommands = section => {
  const lines = section.split('\n');
  const commands = [];
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    const keyIndent = match[1].length;
    const inline = match[2].trim();
    if (inline && !/^[|>][-+]?$/.test(inline)) {
      commands.push(stripShellComment(inline));
      continue;
    }
    // Block scalar (`run: |`): take the indented lines, skipping the next key.
    const block = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === '') {
        block.push('');
        continue;
      }
      const indent = line.match(/^\s*/)[0].length;
      if (indent <= keyIndent) break;
      block.push(stripShellComment(line.trim()));
    }
    commands.push(block.join('\n').trim());
    i = j - 1;
  }
  return commands.filter(Boolean);
};
const goRuns = runCommands(goJob);
const runMatches = re => goRuns.some(command => re.test(command));

check('ci: go job builds ./cmd/lineops-server',
  runMatches(/(^|\s)go\s+build\b[^\n]*\.\/cmd\/lineops-server/),
  'add a run: step with CGO_ENABLED=0 go build ... ./cmd/lineops-server');
check('ci: go job still builds ./cmd/lineops-engine',
  runMatches(/(^|\s)go\s+build\b[^\n]*\.\/cmd\/lineops-engine/),
  'the engine is a separate artifact and must keep building');
check('ci: go job runs go test -race',
  runMatches(/(^|\s)go\s+test\b[^\n]*\s-race(\s|$)/),
  'race detector is required for the Go server');

// --- Production images must not fall back to the Node server ----------------
// Match the Node binary next to server/index.mjs in any argv form:
// shell (`node server/index.mjs`), exec form (`["node", "server/index.mjs"]`),
// with a path (`/usr/bin/node`) or flags in between.
const runsNodeServer = text => text.split('\n').some(raw => {
  const tokens = stripShellComment(raw).match(/"[^"]*"|'[^']*'|[^\s,;\[\]{}()]+/g) || [];
  const argv = tokens.map(token => token.replace(/^["']|["']$/g, ''));
  const isNode = token => /(^|\/)(node|nodejs)(\.exe)?$/i.test(token);
  return argv.some((token, i) => isNode(token)
    && argv.slice(i + 1).some(arg => arg === 'server/index.mjs' || arg.endsWith('/server/index.mjs')));
});

const productionFiles = [
  'Dockerfile',
  'docker-compose.yml',
  'deploy/docker-compose.prod.yml',
  'deploy/deploy-legacy.sh',
  'scripts/test-local-messenger.mjs',
];
for (const file of productionFiles) {
  check(`${file}: runs node server/index.mjs`, !runsNodeServer(read(file)));
}
check('.github/workflows/images.yml: builds a Node server image', !runsNodeServer(workflow));

// npm run server / dev:server должны запускать Go-сервер, а не Node-оракул
const pkg = JSON.parse(read('package.json'));
for (const name of ['server', 'dev:server']) {
  const cmd = (pkg.scripts && pkg.scripts[name]) || '';
  check(`package.json: scripts.${name} is missing`, cmd.length > 0);
  check(`package.json: scripts.${name} runs node server/index.mjs`, !runsNodeServer(cmd), cmd);
  check(`package.json: scripts.${name} starts scripts/serve-go.sh`, cmd.includes('scripts/serve-go.sh'), cmd);
}
check('scripts/serve-go.sh exists', read('scripts/serve-go.sh').includes('lineops-server'));

// --- Dockerfile api stage: Go binary, version args and a health probe -------
const dockerfile = read('Dockerfile');
const stage = name => {
  const start = dockerfile.indexOf(` AS ${name}`);
  if (start === -1) return '';
  const end = dockerfile.indexOf('\n# ──', start + 1);
  return dockerfile.slice(start, end === -1 ? undefined : end);
};
const apiStage = stage('api');
const goBuildStage = stage('go-build');

check('Dockerfile: api stage missing', apiStage.length > 0);
// The go-build stage must compile the server, and the api stage must copy that
// binary: a build in an unrelated stage cannot satisfy the api image.
check('Dockerfile: go-build stage builds ./cmd/lineops-server',
  /RUN\b[^\n]*\bgo\s+build\b[^\n]*\.\/cmd\/lineops-server/.test(goBuildStage));
check('Dockerfile: api stage copies the Go server binary',
  /COPY\s+--from=go-build\s+\/out\/lineops-server\b/.test(apiStage));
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
