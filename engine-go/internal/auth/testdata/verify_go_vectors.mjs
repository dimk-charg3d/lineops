/**
 * Checks the Go-generated vectors in ./go_vectors.json against the tracked
 * Node implementation. Self-contained: Node built-ins + server/*.mjs only.
 *
 * Run from anywhere:
 *   node engine-go/internal/auth/testdata/verify_go_vectors.mjs
 */
import { readFileSync } from 'node:fs';
import { verifyToken } from '../../../../server/auth.mjs';
import { createSealer } from '../../../../server/seal.mjs';

const fixture = JSON.parse(readFileSync(new URL('./go_vectors.json', import.meta.url), 'utf8'));

const payload = verifyToken(fixture.jwt.token, fixture.jwt.secret);
if (!payload) throw new Error('Node rejected the Go-generated JWT');
for (const [name, want] of Object.entries(fixture.jwt.claims)) {
  if (payload[name] !== want) {
    throw new Error(`JWT claim ${name}: got ${JSON.stringify(payload[name])}, want ${JSON.stringify(want)}`);
  }
}
if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') {
  throw new Error('Go-generated JWT is missing iat/exp');
}
if (payload.exp - payload.iat !== fixture.jwt.ttlSeconds) {
  throw new Error(`JWT ttl: got ${payload.exp - payload.iat}, want ${fixture.jwt.ttlSeconds}`);
}

const opened = createSealer(fixture.seal.keyHex).open(fixture.seal.sealed, fixture.seal.aad);
if (opened !== fixture.seal.plain) {
  throw new Error(`seal: got ${JSON.stringify(opened)}, want ${JSON.stringify(fixture.seal.plain)}`);
}

console.log('GO_VECTORS_OK');
