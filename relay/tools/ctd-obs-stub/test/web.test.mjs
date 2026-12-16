// The web side: /healthz, the identity page, echo. Paths are what Relay's proxy forwards: the /obs
// prefix is stripped before the stub sees them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { startStub, parseConfig, ConfigError } from '../lib/stub.mjs';
import { signIdentity, inspectIdentity } from '../lib/identity.mjs';
import { tmpdir, getJson } from './helpers.mjs';

let stub, dir, secret, idFile;

const claims = (over = {}) => {
  const iat = Date.now();
  return { v: 1, uid: 'u_1', name: 'alice', role: 'admin', owner: true, sid: 'abcdefghijklmnopqrstuvwxyz012345', iat, exp: iat + 30_000, jti: crypto.randomBytes(16).toString('base64url'), m: 'GET', p: '/', ...over };
};

before(async () => {
  dir = tmpdir();
  secret = crypto.randomBytes(32);
  idFile = path.join(dir, 'identity.key');
  fs.writeFileSync(idFile, `${secret.toString('hex')}\n`, { mode: 0o600 });
  stub = await startStub(parseConfig({ CTD_OBS_SUPERVISED: '1', CTD_OBS_IDENTITY_FILE: idFile }, ['--web-port', '0', '--ws-port', '0']), { log: () => {} });
  await stub.ready;
});
after(() => stub.stop());

test('GET /healthz reports the contract shape', async () => {
  const { status, body } = await getJson(stub.webPort, '/healthz');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body).sort(), ['cpu', 'fps', 'obs', 'ok', 'outputs', 'skippedFrames']);
  assert.equal(body.ok, true);
  assert.equal(body.obs, 'running');
  assert.deepEqual(body.outputs, { landscape: 'off', vertical: 'off' });
});

test('the page at / (what /obs/ is after the prefix is stripped) shows a verified identity and links under the base path', async () => {
  const res = await fetch(`http://127.0.0.1:${stub.webPort}/`, { headers: { 'x-relaypro-identity': signIdentity(secret, claims()), 'x-forwarded-prefix': '/obs' } });
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /data-verified="true"/);
  assert.match(html, /id="identity-name">alice</);
  assert.match(html, /data-base-path="\/obs" data-forwarded-prefix="\/obs"/);
  assert.match(html, /id="link-whoami" href="\/obs\/whoami"/);
});

test('whoami: missing, bad MAC, wrong path, replay, expired', async () => {
  const who = (headers, p = '/whoami') => getJson(stub.webPort, p, { headers });
  assert.deepEqual((await who({})).body.identity, { present: false });
  const other = signIdentity(crypto.randomBytes(32), claims({ p: '/whoami' }));
  assert.equal((await who({ 'x-relaypro-identity': other })).body.identity.reason, 'bad mac');
  assert.equal((await who({ 'x-relaypro-identity': signIdentity(secret, claims({ p: '/' })) })).body.identity.reason, 'names another request');
  // Bound to the path as the stub receives it: one signed for the path before the prefix was stripped is another request.
  assert.equal((await who({ 'x-relaypro-identity': signIdentity(secret, claims({ p: '/obs/whoami' })) })).body.identity.reason, 'names another request');
  const once = signIdentity(secret, claims({ p: '/whoami?x=1' }));
  const first = await who({ 'x-relaypro-identity': once }, '/whoami?x=1');
  assert.equal(first.body.identity.verified, true);
  assert.equal(first.body.identity.claims.name, 'alice');
  assert.equal((await who({ 'x-relaypro-identity': once }, '/whoami?x=1')).body.identity.reason, 'replayed');
  const old = claims({ p: '/whoami', iat: Date.now() - 60_000, exp: Date.now() - 30_000 });
  assert.equal((await who({ 'x-relaypro-identity': signIdentity(secret, old) })).body.identity.reason, 'expired');
});

test('echo returns method, path and headers (for proxy tests)', async () => {
  const { body } = await getJson(stub.webPort, '/echo?q=1', { method: 'POST', headers: { 'x-test': 'yes', 'x-forwarded-prefix': '/obs', 'content-type': 'application/json' }, body: '{"a":1}' });
  assert.equal(body.method, 'POST');
  assert.equal(body.path, '/echo?q=1');
  assert.equal(body.basePath, '/obs');
  assert.equal(body.forwardedPrefix, '/obs');
  assert.equal(body.headers['x-test'], 'yes');
  assert.deepEqual(body.body, { a: 1 });
});

test('a path that still carries the prefix is refused as not stripped; unknown paths are 404', async () => {
  for (const p of ['/obs', '/obs/', '/obs/whoami', '/obs/echo', '/obs/healthz', '/obs/ws']) {
    const r = await getJson(stub.webPort, p, { headers: { 'x-relaypro-identity': signIdentity(secret, claims({ p })) } });
    assert.equal(r.status, 404, p);
    assert.equal(r.body.code, 'prefix_not_stripped', p);
  }
  const r = await getJson(stub.webPort, '/elsewhere');
  assert.equal(r.status, 404);
  assert.equal(r.body.code, undefined);
  // /obsolete is not under /obs.
  assert.equal((await getJson(stub.webPort, '/obsolete')).body.code, undefined);
});

test('inspectIdentity without a secret file reports why', () => {
  const r = inspectIdentity(signIdentity(secret, claims()), { file: '', method: 'GET', path: '/' });
  assert.equal(r.verified, false);
  assert.match(r.reason, /CTD_OBS_IDENTITY_FILE/);
});

test('config: env defaults, flags, and bad values', () => {
  const c = parseConfig({}, []);
  assert.equal(c.webPort, 4860);
  assert.equal(c.wsPort, 4455);
  assert.equal(c.basePath, '/obs');
  assert.equal(c.host, '127.0.0.1');
  assert.equal(parseConfig({ CTD_OBS_WEB_BASE_PATH: 'studio/' }).basePath, '/studio');
  assert.deepEqual(parseConfig({}, ['--unhealthy', 'low-fps,high-cpu']).unhealthy, ['low-fps', 'high-cpu']);
  assert.throws(() => parseConfig({}, ['--unhealthy=sad']), ConfigError);
  assert.throws(() => parseConfig({}, ['--bogus']), ConfigError);
  assert.throws(() => parseConfig({ CTD_OBS_WEB_PORT: 'x' }), ConfigError);
});

test('unhealthy modes shape /healthz', async () => {
  const set = (body) => getJson(stub.webPort, '/__stub/health', { method: 'POST', body: JSON.stringify(body) });
  let h = (await set({ unhealthy: ['low-fps'] })).body;
  assert.equal(h.ok, false);
  assert.equal(h.fps, 9);
  h = (await getJson(stub.webPort, '/healthz')).body;
  assert.ok(h.skippedFrames > 0);
  h = (await set({ unhealthy: ['no-outputs'], skippedFrames: null })).body;
  assert.deepEqual(h.outputs, { landscape: 'error', vertical: 'error' });
  h = (await set({ unhealthy: ['high-cpu'] })).body;
  assert.equal(h.ok, false);
  h = (await set({ unhealthy: ['starting'] })).body;
  assert.equal(h.obs, 'starting');
  h = (await set({ unhealthy: [], outputs: { landscape: 'live' } })).body;
  assert.equal(h.ok, true);
  assert.equal(h.outputs.landscape, 'live');
  await set({ outputs: null });
  // hang: the probe never gets an answer
  await set({ unhealthy: ['hang'] });
  await assert.rejects(fetch(`http://127.0.0.1:${stub.webPort}/healthz`, { signal: AbortSignal.timeout(300) }));
  await set({ unhealthy: [] });
});
