// Cross-check: a header signed by Relay's own code (relay/server/src/studio/identity.ts) for audience
// ctd-obs verifies in the stub, and one signed for Overlay (audience ctd-overlay) does not. Needs Relay's dependencies (tsx): skipped unless relay/node_modules is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectIdentity } from '../lib/identity.mjs';
import { tmpdir } from './helpers.mjs';

const relay = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tsx = path.join(relay, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
const identityTs = path.join(relay, 'server', 'src', 'studio', 'identity.ts');

test('a header from Relay\'s signIdentity verifies in the stub', { skip: !fs.existsSync(tsx) && 'relay/node_modules not installed', timeout: 60_000 }, () => {
  const dir = tmpdir();
  const secret = crypto.randomBytes(32);
  const file = path.join(dir, 'identity.key');
  fs.writeFileSync(file, `${secret.toString('hex')}\n`);
  const iat = Date.now();
  const claims = { v: 1, uid: 'u_1', name: 'alice', role: 'operator', owner: false, sid: 'abcdefghijklmnopqrstuvwxyz012345', iat, exp: iat + 30_000, jti: crypto.randomBytes(16).toString('base64url'), m: 'GET', p: '/obs/?x=1' };
  const script = `import { signIdentity } from ${JSON.stringify(identityTs)};
const secret = Buffer.from(process.env.SECRET, 'hex');
const claims = JSON.parse(process.env.CLAIMS);
process.stdout.write(JSON.stringify({ obs: signIdentity(secret, claims, 'ctd-obs'), overlay: signIdentity(secret, claims, 'ctd-overlay') }));`;
  const scriptFile = path.join(dir, 'sign.mts');
  fs.writeFileSync(scriptFile, script);
  const r = spawnSync(tsx, [scriptFile], { cwd: relay, encoding: 'utf8', env: { ...process.env, SECRET: secret.toString('hex'), CLAIMS: JSON.stringify(claims) } });
  assert.equal(r.status, 0, r.stderr);
  const headers = JSON.parse(r.stdout);
  const got = inspectIdentity(headers.obs, { file, method: 'GET', path: '/obs/?x=1', seen: new Map() });
  assert.equal(got.verified, true, got.reason);
  assert.deepEqual(got.claims, { ...claims, aud: 'ctd-obs' });
  const overlay = inspectIdentity(headers.overlay, { file, method: 'GET', path: '/obs/?x=1', seen: new Map() });
  assert.equal(overlay.verified, false);
  assert.equal(overlay.reason, 'bad mac');
});
