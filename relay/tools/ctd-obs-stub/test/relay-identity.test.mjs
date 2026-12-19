// Cross-check: a header made by Relay's own code (relay/server/src/studio/identity.ts) for CTD OBS
// (createObsIdentity, audience ctd-obs) verifies in the stub; one made for Overlay is refused. Needs Relay's dependencies (tsx): skipped unless relay/node_modules is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIdentityVerifier } from '../lib/identity.mjs';
import { tmpdir } from './helpers.mjs';

const relay = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tsx = path.join(relay, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
const identityTs = path.join(relay, 'server', 'src', 'studio', 'identity.ts');

test('a header Relay\'s own code makes (createObsIdentity, as its proxy does) verifies in the stub; Overlay\'s does not', { skip: !fs.existsSync(tsx) && 'relay/node_modules not installed', timeout: 60_000 }, () => {
  const dir = tmpdir();
  const file = path.join(dir, 'relay-identity.key');
  const uid = crypto.randomUUID();
  // Relay makes the secret file, then signs for a signed-in admin's GET of /obs/?x=1, which the
  // child receives as /?x=1 (the prefix stripped): that path is what is signed.
  const script = `import { createObsIdentity, createStudioIdentity } from ${JSON.stringify(identityTs)};
const users = () => [{ id: process.env.UID_, role: 'admin', createdAt: '2026-01-01T00:00:00.000Z' }];
const req = { user: { id: process.env.UID_, username: 'alice', role: 'admin' }, authSession: { id: 'session-for-tests' }, method: 'GET' };
const obs = createObsIdentity({ file: process.env.KEY_FILE, users });
obs.ensure();
// The same secret on purpose: the audience alone must keep Overlay's header out.
const overlay = createStudioIdentity({ file: process.env.KEY_FILE, users });
overlay.ensure();
process.stdout.write(JSON.stringify({ obs: obs.headersFor(req, '/?x=1')['x-relaypro-identity'], overlay: overlay.headersFor(req, '/?x=1')['x-relaypro-identity'] }));`;
  const scriptFile = path.join(dir, 'sign.mts');
  fs.writeFileSync(scriptFile, script);
  const r = spawnSync(tsx, [scriptFile], { cwd: relay, encoding: 'utf8', env: { ...process.env, KEY_FILE: file, UID_: uid } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(file, 'utf8'), /^[0-9a-f]{64}\n$/);
  // As the stub gets it from Relay's proxy: over loopback, with the forwarding headers, at the stripped path.
  const headers = JSON.parse(r.stdout);
  const req = (url, header = headers.obs) => ({ method: 'GET', url, headers: { 'x-forwarded-for': '192.0.2.10', 'x-relaypro-identity': header }, socket: { remoteAddress: '127.0.0.1' } });
  const verifier = createIdentityVerifier({ file });
  assert.equal(verifier.of(req('/obs/?x=1')).reason, 'another-request');
  const got = verifier.of(req('/?x=1'));
  assert.equal(got.verified, true, got.reason);
  assert.deepEqual(got.user, { uid, name: 'alice', role: 'admin', owner: true });
  assert.equal(got.claims.exp - got.claims.iat, 30_000);
  assert.equal(got.claims.aud, 'ctd-obs');
  assert.equal(verifier.of(req('/?x=1', headers.overlay)).reason, 'audience');
});
