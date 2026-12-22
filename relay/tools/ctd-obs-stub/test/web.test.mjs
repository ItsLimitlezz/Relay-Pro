// The web side: /healthz, the identity page, the page WebSocket, echo. Paths are what Relay's proxy
// forwards: the /obs prefix is stripped before the stub sees them. The identity header is checked
// the way Overlay checks its own (overlay/src/auth/relay-identity.js), and a request without a
// valid one is refused.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startStub, parseConfig, ConfigError } from '../lib/stub.mjs';
import { signIdentity, createIdentityVerifier } from '../lib/identity.mjs';
import { supervisedEnv, getJson, sleep } from './helpers.mjs';

let stub, dir, secret;

const claims = (over = {}) => {
  const iat = Date.now();
  return { v: 1, uid: 'u_1', name: 'alice', role: 'admin', owner: true, sid: 'abcdefghijklmnopqrstuvwxyz012345', iat, exp: iat + 30_000, jti: crypto.randomBytes(16).toString('base64url'), m: 'GET', p: '/', ...over };
};
// What Relay's proxy adds to everything it forwards (studio/proxy.ts upstreamHeaders).
const FORWARDED = { 'x-forwarded-for': '192.0.2.10', 'x-forwarded-proto': 'http', 'x-forwarded-host': 'overlay.example.com', 'x-forwarded-prefix': '/obs' };
const signed = (over = {}, key = secret) => ({ ...FORWARDED, 'x-relaypro-identity': signIdentity(key, claims(over)) });

before(async () => {
  const sup = supervisedEnv();
  ({ dir, secret } = sup);
  stub = await startStub(parseConfig(sup.env, ['--web-port', '0', '--ws-port', '0']), { log: () => {} });
  await stub.ready;
});
after(() => stub.stop());

test('GET /healthz reports the contract shape, with no identity', async () => {
  const { status, body } = await getJson(stub.webPort, '/healthz');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body).sort(), ['cpu', 'fps', 'obs', 'ok', 'outputs', 'record', 'skippedFrames']);
  assert.deepEqual(body.record, { active: false, paused: false, timecode: '00:00:00.000' });
  assert.equal(body.ok, true);
  assert.equal(body.obs, 'running');
  assert.deepEqual(body.outputs, { landscape: 'off', vertical: 'off' });
});

test('the page at / (what /obs/ is after the prefix is stripped) shows who Relay signed in, and links under the base path', async () => {
  const res = await fetch(`http://127.0.0.1:${stub.webPort}/`, { headers: signed() });
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /data-verified="true"/);
  assert.match(html, /id="identity-name">alice</);
  assert.match(html, /id="identity-role">admin</);
  assert.match(html, /data-base-path="\/obs" data-forwarded-prefix="\/obs"/);
  assert.match(html, /id="link-whoami" href="\/obs\/whoami"/);
  assert.match(html, /<script src="\/obs\/app\.js" defer>/);
  // Never the session's hash or the header itself.
  assert.ok(!html.includes('abcdefghijklmnopqrstuvwxyz012345'));
  const js = await fetch(`http://127.0.0.1:${stub.webPort}/app.js`, { headers: signed({ p: '/app.js' }) });
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /^text\/javascript/);
  assert.match(await js.text(), /new WebSocket\(/);
});

test('no identity, or one that does not hold, is refused with 401: the page, /whoami, /app.js', async () => {
  for (const p of ['/', '/whoami', '/app.js', '/nothing-here']) {
    const none = await getJson(stub.webPort, p, { headers: FORWARDED });
    assert.equal(none.status, 401, p);
    assert.deepEqual(none.body, { error: 'unauthorized', code: 'identity_required', reason: null }, p);
    const forged = await getJson(stub.webPort, p, { headers: signed({ p }, crypto.randomBytes(32)) });
    assert.equal(forged.status, 401, p);
    assert.deepEqual(forged.body, { error: 'unauthorized', code: 'identity_invalid', reason: 'signature' }, p);
  }
});

test('whoami: the reasons a header is refused for, as Overlay names them', async () => {
  const who = (headers, p = '/whoami') => getJson(stub.webPort, p, { headers });
  const refused = async (headers, reason, p) => {
    const r = await who(headers, p);
    assert.equal(r.status, 401, reason);
    assert.equal(r.body.reason, reason);
  };
  await refused(signed({ p: '/whoami' }, crypto.randomBytes(32)), 'signature');
  await refused(signed({ p: '/' }), 'another-request');
  await refused(signed({ p: '/whoami', m: 'POST' }), 'another-request');
  // Bound to the path as the stub receives it: one signed for the path before the prefix was stripped is another request.
  await refused(signed({ p: '/obs/whoami' }), 'another-request');
  // The query is part of it.
  await refused(signed({ p: '/whoami' }), 'another-request', '/whoami?x=1');

  const once = signed({ p: '/whoami?x=1' });
  const first = await who(once, '/whoami?x=1');
  assert.equal(first.status, 200);
  assert.equal(first.body.identity.verified, true);
  assert.equal(first.body.identity.claims.name, 'alice');
  assert.equal(first.body.path, '/whoami?x=1');
  assert.equal(first.body.basePath, '/obs');
  assert.equal(first.body.forwardedPrefix, '/obs');
  await refused(once, 'replayed', '/whoami?x=1');

  const t = Date.now();
  await refused(signed({ p: '/whoami', iat: t - 60_000, exp: t - 30_000 }), 'expired');
  await refused(signed({ p: '/whoami', iat: t + 60_000, exp: t + 90_000 }), 'bad-time');
  await refused(signed({ p: '/whoami', iat: t, exp: t + 61_000 }), 'bad-time');
  await refused(signed({ p: '/whoami', iat: t, exp: t }), 'bad-time');
  for (const bad of [{ v: 2 }, { uid: 'no spaces' }, { name: '' }, { role: 'viewer' }, { role: 'operator', owner: true }, { sid: 'short' }, { jti: 'short' }, { iat: '1' }, { m: 1 }]) {
    await refused(signed({ p: '/whoami', ...bad }), 'malformed');
  }
  await refused({ ...FORWARDED, 'x-relaypro-identity': 'v1.only-two' }, 'malformed');
  await refused({ ...FORWARDED, 'x-relaypro-identity': `v1.${'a'.repeat(5000)}.b` }, 'malformed');
  // Straight from a client (nothing a proxy adds): never taken, even with a good signature.
  await refused({ 'x-relaypro-identity': signIdentity(secret, claims({ p: '/whoami' })) }, 'not-from-relay');
});

test('the verifier: loopback only, the secret read again at most every 5 s, results kept per request', () => {
  let t = Date.now();
  const file = path.join(dir, 'rotating.key');
  const first = crypto.randomBytes(32);
  fs.writeFileSync(file, `${first.toString('hex')}\n`);
  const v = createIdentityVerifier({ file, now: () => t });
  const req = (header, over = {}) => ({ method: 'GET', url: '/', headers: { 'x-forwarded-for': '192.0.2.10', 'x-relaypro-identity': header }, socket: { remoteAddress: '127.0.0.1' }, ...over });
  const mk = (key) => signIdentity(key, claims({ iat: t, exp: t + 30_000 }));

  assert.equal(v.of(req(mk(first))).verified, true);
  assert.equal(v.of(req(mk(first), { socket: { remoteAddress: '::ffff:127.0.0.1' } })).verified, true);
  assert.equal(v.of(req(mk(first), { socket: { remoteAddress: '::1' } })).verified, true);
  assert.equal(v.of(req(mk(first), { socket: { remoteAddress: '192.0.2.7' } })).reason, 'not-from-relay');
  assert.deepEqual(v.of({ method: 'GET', url: '/', headers: {}, socket: { remoteAddress: '127.0.0.1' } }), { present: false });

  // The same request object asked twice is one check (an open stream checked again), not a replay.
  const same = req(mk(first));
  assert.equal(v.of(same).verified, true);
  assert.equal(v.of(same).verified, true);

  // Relay made a new secret: not taken within 5 s of the last read, taken after.
  const next = crypto.randomBytes(32);
  fs.writeFileSync(file, `${next.toString('hex')}\n`);
  t += 1_000;
  assert.equal(v.of(req(mk(next))).reason, 'signature');
  t += 5_000;
  assert.equal(v.of(req(mk(next))).verified, true);
  assert.equal(v.of(req(mk(first))).reason, 'signature');

  // No secret at all: refused, never trusted.
  const none = createIdentityVerifier({ file: '' });
  assert.equal(none.of(req(mk(first))).reason, 'no-secret');
  const missing = createIdentityVerifier({ file: path.join(dir, 'nope.key') });
  assert.equal(missing.of(req(mk(first))).reason, 'no-secret');
});

// A WebSocket handshake by hand, so the test can send the headers Relay's proxy would.
function upgrade(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), ...headers } });
    req.on('error', reject);
    req.on('response', (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.on('upgrade', (res, socket, head) => {
      let buf = head;
      const messages = [];
      const waiters = [];
      const pump = () => {
        // Server frames: unmasked, text, short enough here for the 7-bit or 16-bit length.
        for (;;) {
          if (buf.length < 2) return;
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            off = 4;
          }
          if (buf.length < off + len) return;
          const opcode = buf[0] & 0x0f;
          const payload = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          const msg = opcode === 0x8 ? { close: payload.length >= 2 ? payload.readUInt16BE(0) : 1005 } : JSON.parse(payload.toString('utf8'));
          const w = waiters.shift();
          if (w) w(msg);
          else messages.push(msg);
        }
      };
      socket.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        pump();
      });
      const send = (text) => {
        const data = Buffer.from(text, 'utf8');
        const mask = crypto.randomBytes(4);
        const out = Buffer.alloc(6 + data.length);
        out[0] = 0x81;
        out[1] = 0x80 | data.length;
        mask.copy(out, 2);
        for (let i = 0; i < data.length; i++) out[6 + i] = data[i] ^ mask[i & 3];
        socket.write(out);
      };
      pump();
      resolve({ status: res.statusCode, socket, send, next: () => (messages.length ? Promise.resolve(messages.shift()) : new Promise((r) => waiters.push(r))) });
    });
    req.end();
  });
}

test('the page WebSocket at /ws: the upgrade is taken only with a valid identity for GET /ws', async () => {
  // No header, a forged one, one for another path, one signed before the prefix was stripped: all refused.
  assert.deepEqual(await upgrade(stub.webPort, '/ws', FORWARDED), { status: 401, body: { error: 'unauthorized', code: 'identity_required', reason: null } });
  assert.equal((await upgrade(stub.webPort, '/ws', signed({ p: '/ws' }, crypto.randomBytes(32)))).body.reason, 'signature');
  assert.equal((await upgrade(stub.webPort, '/ws', signed({ p: '/' }))).body.reason, 'another-request');
  assert.equal((await upgrade(stub.webPort, '/ws', signed({ p: '/obs/ws' }))).body.reason, 'another-request');
  const unstripped = await upgrade(stub.webPort, '/obs/ws', signed({ p: '/obs/ws' }));
  assert.equal(unstripped.status, 404);
  assert.equal(unstripped.body.code, 'prefix_not_stripped');
  assert.equal((await upgrade(stub.webPort, '/elsewhere', signed({ p: '/elsewhere' }))).status, 404);
  const once = signed({ p: '/ws' });
  const ws = await upgrade(stub.webPort, '/ws', once);
  assert.equal(ws.status, 101);
  assert.equal((await upgrade(stub.webPort, '/ws', once)).body.reason, 'replayed');

  // Open: a hello with who it is, an echo, and what OBS does (a scene change) pushed to the page.
  const hello = await ws.next();
  assert.deepEqual(hello, { type: 'hello', path: '/ws', user: { uid: 'u_1', name: 'alice', role: 'admin', owner: true }, obs: 'running', program: 'Main' });
  assert.equal((await getJson(stub.webPort, '/__stub/state')).body.pageSockets, 1);
  ws.send('ping');
  assert.deepEqual(await ws.next(), { type: 'echo', data: 'ping' });
  await getJson(stub.webPort, '/__stub/scene', { method: 'POST', body: JSON.stringify({ sceneName: 'BRB' }) });
  assert.deepEqual(await ws.next(), { type: 'scene', sceneName: 'BRB' });
  await getJson(stub.webPort, '/__stub/scene', { method: 'POST', body: JSON.stringify({ sceneName: 'Main' }) });
  ws.socket.destroy();
  for (let i = 0; i < 50 && (await getJson(stub.webPort, '/__stub/state')).body.pageSockets !== 0; i++) await sleep(20);
  assert.equal((await getJson(stub.webPort, '/__stub/state')).body.pageSockets, 0);
});

test('echo reports what was forwarded and never refuses (for proxy tests)', async () => {
  const { status, body } = await getJson(stub.webPort, '/echo?q=1', { method: 'POST', headers: { ...FORWARDED, 'x-test': 'yes', 'content-type': 'application/json' }, body: '{"a":1}' });
  assert.equal(status, 200);
  assert.equal(body.method, 'POST');
  assert.equal(body.path, '/echo?q=1');
  assert.equal(body.basePath, '/obs');
  assert.equal(body.forwardedPrefix, '/obs');
  assert.equal(body.headers['x-test'], 'yes');
  assert.deepEqual(body.body, { a: 1 });
  assert.deepEqual(body.identity, { present: false, verified: false, reason: null, claims: null });

  const good = await getJson(stub.webPort, '/echo', { headers: signed({ p: '/echo', name: 'bob', role: 'operator', owner: false }) });
  assert.equal(good.body.identity.verified, true);
  assert.equal(good.body.identity.claims.name, 'bob');
  // A header that does not hold is still answered, with why, and what it claimed (not verified).
  const header = signed({ p: '/obs/echo' });
  const bad = await getJson(stub.webPort, '/echo', { headers: header });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.identity.verified, false);
  assert.equal(bad.body.identity.reason, 'another-request');
  assert.equal(bad.body.identity.claims.p, '/obs/echo');
  // A header echo has answered for is spent, like any other.
  const once = signed({ p: '/echo' });
  assert.equal((await getJson(stub.webPort, '/echo', { headers: once })).body.identity.verified, true);
  assert.equal((await getJson(stub.webPort, '/echo', { headers: once })).body.identity.reason, 'replayed');
});

test('a path that still carries the prefix is refused as not stripped; unknown paths are 404', async () => {
  for (const p of ['/obs', '/obs/', '/obs/whoami', '/obs/echo', '/obs/healthz', '/obs/ws']) {
    const r = await getJson(stub.webPort, p, { headers: signed({ p }) });
    assert.equal(r.status, 404, p);
    assert.equal(r.body.code, 'prefix_not_stripped', p);
  }
  const r = await getJson(stub.webPort, '/elsewhere', { headers: signed({ p: '/elsewhere' }) });
  assert.equal(r.status, 404);
  assert.equal(r.body.code, undefined);
  // /obsolete is not under /obs.
  assert.equal((await getJson(stub.webPort, '/obsolete', { headers: signed({ p: '/obsolete' }) })).body.code, undefined);
});

test('the control API is for tests, straight to the port: a request Relay\'s proxy forwarded never finds it', async () => {
  assert.equal((await getJson(stub.webPort, '/__stub/state')).status, 200);
  for (const headers of [FORWARDED, { 'x-forwarded-for': '192.0.2.10' }, { 'x-forwarded-prefix': '/obs' }, { via: '1.1 relay' }, signed({ p: '/__stub/state' }), { 'x-relaypro-identity': 'anything' }]) {
    assert.deepEqual(await getJson(stub.webPort, '/__stub/state', { headers }), { status: 404, body: { error: 'not_found' } });
  }
  // A signed-in person's POST through /obs/__stub/crash does nothing.
  const crash = await getJson(stub.webPort, '/__stub/crash', { method: 'POST', headers: signed({ m: 'POST', p: '/__stub/crash' }), body: '{}' });
  assert.equal(crash.status, 404);
  await sleep(150);
  assert.equal((await getJson(stub.webPort, '/healthz')).status, 200);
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

test('POST /__stub/record: a recording that never grows and a stop that does nothing, as Relay must notice them', async () => {
  const set = (body) => getJson(stub.webPort, '/__stub/record', { method: 'POST', body: JSON.stringify(body) });
  const record = (action) => getJson(stub.webPort, '/api/record', { method: 'POST', headers: { ...signed({ m: 'POST', p: '/api/record' }), 'content-type': 'application/json' }, body: JSON.stringify({ action }) });
  try {
    assert.deepEqual((await set({ noWrite: true, noStop: true, bytes: true })).body, { noWrite: true, noStop: true, bytes: true, record: { active: false, paused: false, timecode: '00:00:00.000', bytes: 0 } });
    assert.equal((await record('start')).status, 200);
    await sleep(120);
    // It says it records, and nothing moves.
    const frozen = (await getJson(stub.webPort, '/healthz')).body.record;
    assert.deepEqual(frozen, { active: true, paused: false, timecode: '00:00:00.000', bytes: 0 });
    // A stop is taken (200) and it goes on recording.
    const stopped = await record('stop');
    assert.equal(stopped.status, 200);
    assert.equal(stopped.body.record.active, true);
    // It writes again: the running time and the bytes go on. Then a stop stops it.
    await set({ noWrite: false, noStop: false });
    await sleep(120);
    const moving = (await getJson(stub.webPort, '/healthz')).body.record;
    assert.notEqual(moving.timecode, '00:00:00.000');
    assert.ok(moving.bytes > 0);
    assert.equal((await record('stop')).body.record.active, false);
  } finally {
    await set({ noWrite: false, noStop: false, bytes: false });
  }
  // Without `bytes` the report is the real engine's of today.
  assert.deepEqual(Object.keys((await getJson(stub.webPort, '/healthz')).body.record).sort(), ['active', 'lastFile', 'paused', 'timecode']);
});
