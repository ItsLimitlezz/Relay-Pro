// Relay Pro §2, one sign-in: Overlay's managed mode (auth/relay-identity.js, auth/index.js).
// Relay's signed identity header from its proxy on loopback: taken as the Relay user (made or brought
// up to date by Relay's user id, roles mapped, the one who set Relay Pro up the owner); forged,
// expired, replayed, misdirected and non-proxy headers refused; no setup code; Overlay's own sign-in
// off but the owner's break-glass from the LAN; the CSRF header still asked for; the LAN-only rule
// lifted for signed requests only; API tokens and the local token still working.
// Relay's list of its users (PUT /api/v1/relay/people): accounts follow it (removed: turned off,
// tokens refused; a role: changed at once), from Relay itself only, the list it signed, once, in order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { createRelayIdentity, IDENTITY_HEADER, parsePeople, PEOPLE_HEADER, PEOPLE_PATH } from '../src/auth/relay-identity.js';
import { loadConfig } from '../src/config.js';
import { defer, memoryLogger, signedIn, tempDir } from './helpers.js';

const PASSWORD = 'correct horse battery staple';
const OWNER = { uid: '6f1c3a2e-0000-4000-8000-000000000001', name: 'Juan', role: 'admin', owner: true };
const ADMIN = { uid: '6f1c3a2e-0000-4000-8000-000000000002', name: 'sam', role: 'admin', owner: false };
const OPERATOR = { uid: '6f1c3a2e-0000-4000-8000-000000000003', name: 'alex', role: 'operator', owner: false };

function sign(secret, claims) {
  const body = `v1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

// The claims Relay puts in the header for `who` asking `method path` now.
const claimsFor = (who, method, p, over = {}) => {
  const iat = Date.now();
  return { v: 1, sid: `sid-${who.uid.slice(-8)}-abcdefghij`, ...who, iat, exp: iat + 30_000, jti: randomBytes(16).toString('base64url'), m: method, p, ...over };
};

async function managed(t, { env = {}, managedMode = true, options = {} } = {}) {
  const root = tempDir(t);
  const secret = randomBytes(32);
  const file = path.join(root, 'relay-identity.key');
  writeFileSync(file, `${secret.toString('hex')}\n`, { mode: 0o600 });
  const config = loadConfig({
    argv: ['--port', '0'],
    env: {
      SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1',
      SKP_TRUST_PROXY: '127.0.0.1,::1', SKP_BASE_PATH: '/studio', ...(managedMode ? { SKP_RELAY_IDENTITY_FILE: file } : {}), ...env,
    },
  });
  const { log, entries } = memoryLogger();
  const platform = await startPlatform(config, { log, scrypt: { N: 1024 }, ...options });
  defer(t, () => platform.stop());
  // A request as Relay's proxy sends it: from loopback, forwarded, for the client at `ip`.
  const relay = (who, method, p, { body, headers = {}, claims = {}, ip = '192.168.1.20', header } = {}) => fetch(`${platform.url}${p}`, {
    method,
    headers: {
      'x-forwarded-for': ip, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'overlay.example.com', 'x-forwarded-prefix': '/studio',
      ...(who ? { [IDENTITY_HEADER]: header ?? sign(secret, claimsFor(who, method, p, claims)) } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { platform, secret, relay, entries, config };
}

const usersOf = async (platform) => (await (await fetch(`${platform.url}/api/v1/users`, { headers: signedIn(platform) })).json()).items;

test('managed mode: no setup code, Overlay\'s setup is off', async (t) => {
  const { platform, entries } = await managed(t);
  assert.equal(platform.auth.setupCode, undefined);
  assert.equal(platform.auth.managed, true);
  assert.ok(!entries.some((e) => /setup code/i.test(e.msg)), 'Relay\'s setup code is the only one');
  assert.deepEqual(await (await fetch(`${platform.url}/api/v1/setup`)).json(), { needed: false });
  const res = await fetch(`${platform.url}/api/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'AAAA-BBBB-CCCC', username: 'x', password: PASSWORD }) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).type, 'https://skp.dev/errors/managed');
  assert.ok(entries.some((e) => e.msg === 'listening' && e.context.managed === 'Relay Pro'));
});

test('a signed request is the Relay user: made on first sight by Relay user id, roles mapped, the first admin the owner', async (t) => {
  const { platform, relay } = await managed(t);
  const seen = {};
  for (const [who, role] of [[OWNER, 'owner'], [ADMIN, 'admin'], [OPERATOR, 'operator']]) {
    const res = await relay(who, 'GET', '/api/v1/auth/session');
    assert.equal(res.status, 200, who.name);
    const body = await res.json();
    assert.equal(body.via, 'relay');
    assert.equal(body.role, role);
    assert.equal(body.managed, true);
    assert.equal(body.user.username, who.name.toLowerCase());
    assert.match(body.csrf, /^[A-Za-z0-9_-]{43}$/);
    seen[who.uid] = body.user.id;
  }
  // Again: the same accounts, none made twice.
  assert.equal((await (await relay(OWNER, 'GET', '/api/v1/auth/session')).json()).user.id, seen[OWNER.uid]);
  const users = await usersOf(platform);
  assert.deepEqual(users.map((u) => [u.username, u.role]).sort(), [['alex', 'operator'], ['juan', 'owner'], ['sam', 'admin']]);
  // Scopes follow the role: an operator can't manage users.
  assert.equal((await relay(OPERATOR, 'GET', '/api/v1/users')).status, 403);
  assert.equal((await relay(ADMIN, 'GET', '/api/v1/users')).status, 403, 'users:admin is the owner\'s');
  assert.equal((await relay(OWNER, 'GET', '/api/v1/users')).status, 200);

  // Relay changes a role: brought up to date when next seen.
  const promoted = await (await relay({ ...OPERATOR, role: 'admin' }, 'GET', '/api/v1/auth/session')).json();
  assert.equal(promoted.role, 'admin');
  assert.equal(promoted.user.id, seen[OPERATOR.uid]);
  // A new name in Relay: the new name here, the same account.
  const renamed = await (await relay({ ...ADMIN, name: 'Sam.Two' }, 'GET', '/api/v1/auth/session')).json();
  assert.deepEqual([renamed.user.id, renamed.user.username], [seen[ADMIN.uid], 'sam.two']);

  // Relay's owner changes (the first admin removed): one owner, Relay's; the old one an admin.
  const moved = await (await relay({ ...ADMIN, name: 'Sam.Two', owner: true }, 'GET', '/api/v1/auth/session')).json();
  assert.equal(moved.role, 'owner');
  const after = await usersOf(platform);
  assert.deepEqual(after.filter((u) => u.role === 'owner').map((u) => u.id), [seen[ADMIN.uid]]);
  assert.equal(after.find((u) => u.id === seen[OWNER.uid]).role, 'admin');
  // An owner Relay no longer calls one is the role Relay gives.
  assert.equal((await (await relay({ ...ADMIN, name: 'Sam.Two', role: 'operator' }, 'GET', '/api/v1/auth/session')).json()).role, 'operator');
});

test('a Relay user whose name another account has gets its own; Overlay\'s owner from before is the first admin\'s', async (t) => {
  const root = tempDir(t);
  // Overlay with its own owner first (its setup, or moved over from regular Overlay)…
  const env = { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1', SKP_TRUST_PROXY: '127.0.0.1' };
  const { log } = memoryLogger();
  const before = await startPlatform(loadConfig({ argv: ['--port', '0'], env }), { log, scrypt: { N: 1024 } });
  const made = await fetch(`${before.url}/api/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: before.auth.setupCode, username: 'juan', password: PASSWORD }) });
  assert.equal(made.status, 201);
  const ownerId = (await made.json()).user.id;
  await fetch(`${before.url}/api/v1/users`, { method: 'POST', headers: signedIn(before, { 'content-type': 'application/json' }), body: JSON.stringify({ username: 'sam', password: PASSWORD, role: 'viewer' }) });
  await before.stop();
  // …then in Relay Pro, managed.
  const secret = randomBytes(32);
  const file = path.join(root, 'relay-identity.key');
  writeFileSync(file, secret.toString('hex'), { mode: 0o600 });
  const platform = await startPlatform(loadConfig({ argv: ['--port', '0'], env: { ...env, SKP_RELAY_IDENTITY_FILE: file } }), { log, scrypt: { N: 1024 } });
  defer(t, () => platform.stop());
  const ask = (who) => fetch(`${platform.url}/api/v1/auth/session`, { headers: { 'x-forwarded-for': '192.168.1.20', [IDENTITY_HEADER]: sign(secret, claimsFor(who, 'GET', '/api/v1/auth/session')) } }).then((r) => r.json());
  const owner = await ask(OWNER);
  assert.deepEqual([owner.user.id, owner.role], [ownerId, 'owner'], 'the owner from before is the Relay owner\'s account');
  const sam = await ask(ADMIN);
  assert.equal(sam.user.username, 'sam-2', 'by Relay user id, never by name: the local "sam" stays its own');
  assert.equal(sam.role, 'admin');
});

test('forged, expired, replayed and misdirected headers are refused, never signed out', async (t) => {
  const { secret, relay, entries } = await managed(t);
  const p = '/api/v1/auth/session';
  const refused = async (res, what) => {
    assert.equal(res.status, 401, what);
    assert.match((await res.json()).detail, /Relay Pro identity isn't valid/, what);
  };
  // Signed with another secret; a MAC that is cut short; a payload changed after signing.
  await refused(await relay(OWNER, 'GET', p, { header: sign(randomBytes(32), claimsFor(OWNER, 'GET', p)) }), 'another secret');
  const good = sign(secret, claimsFor(OWNER, 'GET', p));
  await refused(await relay(OWNER, 'GET', p, { header: good.slice(0, -4) }), 'a short MAC');
  const [v, , mac] = good.split('.');
  const elevated = Buffer.from(JSON.stringify(claimsFor(OPERATOR, 'GET', p, { role: 'admin', owner: true }))).toString('base64url');
  await refused(await relay(OPERATOR, 'GET', p, { header: `${v}.${elevated}.${mac}` }), 'a changed payload');
  await refused(await relay(OWNER, 'GET', p, { header: 'admin' }), 'not a header at all');
  await refused(await relay(OWNER, 'GET', p, { header: `v2.${good.split('.').slice(1).join('.')}` }), 'another version');
  // Out of time: expired, issued in the future, valid for too long.
  const t0 = Date.now();
  await refused(await relay(OWNER, 'GET', p, { claims: { iat: t0 - 60_000, exp: t0 - 30_000 } }), 'expired');
  await refused(await relay(OWNER, 'GET', p, { claims: { iat: t0 + 60_000, exp: t0 + 90_000 } }), 'from the future');
  await refused(await relay(OWNER, 'GET', p, { claims: { iat: t0, exp: t0 + 3_600_000 } }), 'valid for an hour');
  // For another request: another path, another method, another query.
  await refused(await relay(OWNER, 'GET', p, { claims: { p: '/api/v1/overlays' } }), 'another path');
  await refused(await relay(OWNER, 'GET', p, { claims: { m: 'POST' } }), 'another method');
  await refused(await relay(OWNER, 'GET', '/api/v1/users?limit=5', { claims: { p: '/api/v1/users' } }), 'another query');
  // Malformed claims, even signed: an owner who isn't an admin, an unknown role.
  await refused(await relay(OPERATOR, 'GET', p, { claims: { owner: true } }), 'an operator owner');
  await refused(await relay(OWNER, 'GET', p, { claims: { role: 'owner' } }), 'an unknown role');
  // For another audience: a header Relay signed for CTD OBS (aud: 'ctd-obs'), even with this very secret.
  await refused(await relay(OWNER, 'GET', p, { claims: { aud: 'ctd-obs' } }), 'CTD OBS\'s audience');
  assert.ok(entries.some((e) => /Relay Pro identity header/.test(e.msg) && e.context.reason === 'audience'));
  // Replayed: the same header twice.
  const once = sign(secret, claimsFor(OWNER, 'GET', p));
  assert.equal((await relay(OWNER, 'GET', p, { header: once })).status, 200);
  await refused(await relay(OWNER, 'GET', p, { header: once }), 'replayed');
  assert.ok(entries.some((e) => /Relay Pro identity header/.test(e.msg) && e.context.reason === 'replayed'));
  assert.ok(!JSON.stringify(entries).includes(once), 'the header itself is never logged');
});

test('the header is taken only from a trusted proxy on loopback', async (t) => {
  const { platform, secret } = await managed(t);
  const p = '/api/v1/auth/session';
  // Straight to this port from this machine, with no forwarding headers: not Relay's proxy.
  const direct = await fetch(`${platform.url}${p}`, { headers: { [IDENTITY_HEADER]: sign(secret, claimsFor(OWNER, 'GET', p)) } });
  assert.equal(direct.status, 401);

  // A peer that isn't loopback (another machine), even one listed as a trusted proxy: refused.
  const relay = createRelayIdentity({ file: '/unused', read: () => secret });
  const req = (remoteAddress, proxied) => ({ method: 'GET', url: p, socket: { remoteAddress }, client: { proxied, ip: '192.168.1.20' }, headers: { [IDENTITY_HEADER]: sign(secret, claimsFor(OWNER, 'GET', p)) } });
  assert.equal(relay.of(req('192.0.2.10', true)).reason, 'not-from-relay');
  assert.equal(relay.of(req('::ffff:198.51.100.7', true)).reason, 'not-from-relay');
  assert.equal(relay.of(req('127.0.0.1', false)).reason, 'not-from-relay');
  assert.equal(relay.of(req('::ffff:127.0.0.1', true)).identity.uid, OWNER.uid, 'loopback as IPv4-mapped IPv6 too');
  // One result per request: checked again (an event stream at its heartbeat), still the same.
  const r = req('127.0.0.1', true);
  assert.equal(relay.of(r).identity.uid, OWNER.uid);
  assert.equal(relay.of(r).identity.uid, OWNER.uid);
  // No header: nothing to say.
  assert.deepEqual(relay.of({ headers: {} }), {});
});

test('outside managed mode the header means nothing', async (t) => {
  const { relay } = await managed(t, { managedMode: false });
  const res = await relay(OWNER, 'GET', '/api/v1/auth/session');
  assert.equal(res.status, 401);
  assert.match((await res.json()).detail, /Sign in first/);
});

test('managed mode needs a loopback trusted proxy', () => {
  assert.throws(() => loadConfig({ argv: [], env: { SKP_DATA_DIR: '/tmp/x/data', SKP_CONFIG_DIR: '/tmp/x/config', SKP_RELAY_IDENTITY_FILE: '/tmp/x/key' } }), /SKP_TRUST_PROXY must include 127\.0\.0\.1/);
  const config = loadConfig({ argv: [], env: { SKP_DATA_DIR: '/tmp/x/data', SKP_CONFIG_DIR: '/tmp/x/config', SKP_TRUST_PROXY: '127.0.0.1', SKP_RELAY_IDENTITY_FILE: '/tmp/x/key' } });
  assert.equal(config.relayIdentityFile, '/tmp/x/key');
});

test('a missing or bad secret file stops the platform at startup', async (t) => {
  const root = tempDir(t);
  for (const content of [undefined, 'not hex']) {
    const file = path.join(root, `key-${content ? 'bad' : 'none'}`);
    if (content) writeFileSync(file, content);
    const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_TRUST_PROXY: '127.0.0.1', SKP_RELAY_IDENTITY_FILE: file } });
    await assert.rejects(startPlatform(config, { log: memoryLogger().log }), /identity secret/);
  }
});

test('the LAN-only rule: lifted for a request Relay signed, kept for everything else', async (t) => {
  const { relay } = await managed(t);
  const p = '/api/v1/auth/session';
  const outside = '203.0.113.9';
  // Through Relay from the internet (its tunnel), signed: served.
  assert.equal((await relay(OWNER, 'GET', p, { ip: outside })).status, 200);
  // The same client without Relay's identity, or with a bad one: Overlay's LAN-only 403.
  for (const res of [await relay(null, 'GET', p, { ip: outside }), await relay(OWNER, 'GET', p, { ip: outside, header: sign(randomBytes(32), claimsFor(OWNER, 'GET', p)) })]) {
    assert.equal(res.status, 403);
    assert.match((await res.json()).detail, /local network only/);
  }
  // Overlay pages carry their own keys: no identity, no exception.
  assert.equal((await relay(null, 'GET', '/o/nothing', { ip: outside })).status, 403);
});

test('CSRF: a change through Relay still sends X-SKP-CSRF, derived from the Relay session', async (t) => {
  const { relay } = await managed(t);
  const { csrf } = await (await relay(OWNER, 'GET', '/api/v1/auth/session')).json();
  const change = (headers, who = OWNER) => relay(who, 'PUT', '/api/v1/auth/preferences', { body: { theme: 'dark' }, headers });
  const none = await change({});
  assert.equal(none.status, 403);
  assert.equal((await none.json()).type, 'https://skp.dev/errors/csrf');
  assert.equal((await change({ 'x-skp-csrf': 'nope' })).status, 403);
  // Another Relay session's token (another sid) doesn't do.
  assert.equal((await relay(OWNER, 'PUT', '/api/v1/auth/preferences', { body: { theme: 'dark' }, headers: { 'x-skp-csrf': csrf }, claims: { sid: 'another-session-sid-0000' } })).status, 403);
  assert.equal((await change({ 'x-skp-csrf': csrf })).status, 200);
  // A cross-site page's Origin: refused before anything else.
  assert.equal((await change({ 'x-skp-csrf': csrf, origin: 'https://evil.example' })).status, 403);
});

test('a Relay API token: its level\'s permissions, no CSRF, no account, never accounts or tokens', async (t) => {
  const { platform, relay } = await managed(t);
  const token = (tok, over = {}) => ({ uid: 'tok-0000-4000-8000-000000000009', name: 'Stream Deck', role: tok === 'admin' ? 'admin' : 'operator', owner: false, tok, ...over });
  const before = (await usersOf(platform)).length;
  const status = async (...args) => (await relay(...args)).status;
  const show = { body: { name: 'Friday', date: '2026-12-25', timezone: 'America/Toronto', overlays: [] } };

  for (const level of ['read', 'write', 'admin']) assert.equal(await status(token(level), 'GET', '/api/v1/overlays'), 200, level);
  assert.equal(await status(token('read'), 'POST', '/api/v1/shows', show), 403);
  assert.equal(await status(token('write'), 'POST', '/api/v1/shows', show), 201, 'no X-SKP-CSRF: no browser sends this header by itself');
  assert.equal(await status(token('write'), 'GET', '/api/v1/connections'), 403);
  assert.equal(await status(token('admin'), 'GET', '/api/v1/connections'), 200);

  // Relay never asks for these with a token; refused here as well.
  assert.equal(await status(token('admin'), 'GET', '/api/v1/users'), 403);
  assert.equal(await status(token('admin'), 'GET', '/api/v1/tokens'), 403);
  assert.equal(await status(token('admin'), 'POST', '/api/v1/tokens', { body: { name: 'x' } }), 403);
  assert.equal(await status(token('admin'), 'PUT', '/api/v1/auth/preferences', { body: { theme: 'dark' } }), 403);
  assert.equal((await usersOf(platform)).length, before, 'no account for a token');

  // A level that isn't one, an owner's, or a role that doesn't go with it.
  for (const bad of [token('owner'), token(''), token(null), token('admin', { owner: true }), token('read', { role: 'admin' }), token('admin', { role: 'operator' })]) {
    assert.equal(await status(bad, 'GET', '/api/v1/overlays'), 401, JSON.stringify(bad));
  }
});

test('break-glass: the owner signs in on this port from the local network; nobody else, from nowhere else', async (t) => {
  const { platform, relay } = await managed(t);
  // The owner and an admin, seen through Relay; the owner's break-glass password set on the machine.
  const owner = (await (await relay(OWNER, 'GET', '/api/v1/auth/session')).json()).user;
  const admin = (await (await relay(ADMIN, 'GET', '/api/v1/auth/session')).json()).user;
  for (const u of [owner, admin]) {
    const res = await fetch(`${platform.url}/api/v1/users/${u.id}`, { method: 'PATCH', headers: signedIn(platform, { 'content-type': 'application/json' }), body: JSON.stringify({ password: PASSWORD }) });
    assert.equal(res.status, 200, 'the command line sets a password');
  }
  const login = (username, headers = {}) => fetch(`${platform.url}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ username, password: PASSWORD }) });
  // From the internet (a trusted proxy names the client): refused, before any password is looked at.
  const far = await login('juan', { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' });
  assert.equal(far.status, 403);
  // Nor from an address that is nobody's LAN: Relay Pro's unnamed tunnel visitor (192.0.2.1), 0.0.0.0,
  // reserved ranges and NAT64 (lan mode refuses them first; the sign-in itself refuses them too).
  for (const ip of ['192.0.2.1', '0.0.0.0', '240.0.0.1', '198.18.0.1', '64:ff9b::a00:1']) {
    assert.equal((await login('juan', { 'x-forwarded-for': ip, 'x-forwarded-proto': 'https' })).status, 403, ip);
    await assert.rejects(platform.auth.login({ username: 'juan', password: PASSWORD }, { ip }), { code: 'managed' }, ip);
  }
  // An admin, from the LAN: Overlay's own sign-in is off.
  const notOwner = await login('sam');
  assert.equal(notOwner.status, 403);
  assert.equal((await notOwner.json()).type, 'https://skp.dev/errors/managed');
  // A Relay user made here has no password of its own.
  const operator = (await (await relay(OPERATOR, 'GET', '/api/v1/auth/session')).json()).user;
  assert.equal((await login(operator.username)).status, 401);
  // The owner, from this machine: a session that works on this port.
  const ok = await login('juan');
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  const session = await (await fetch(`${platform.url}/api/v1/auth/session`, { headers: { cookie } })).json();
  assert.deepEqual([session.via, session.role], ['session', 'owner']);
  // From another LAN address (through a trusted proxy on this machine) too.
  const lan = await fetch(`${platform.url}/api/v1/auth/session`, { headers: { cookie, 'x-forwarded-for': '10.0.0.5', 'x-forwarded-proto': 'http' } });
  assert.equal(lan.status, 200);
  // Not from an address that only looks private.
  for (const ip of ['192.0.2.1', '0.0.0.0']) {
    assert.ok(platform.auth.authenticate({ headers: { cookie }, client: { ip }, socket: { remoteAddress: '127.0.0.1' } }).error, ip);
  }
  // A wrong password is still wrong.
  const wrong = await fetch(`${platform.url}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'juan', password: 'not the password at all' }) });
  assert.equal(wrong.status, 401);
});

test('API tokens and the command line\'s local token keep working; a Relay user makes tokens in the Studio', async (t) => {
  const { platform, relay } = await managed(t);
  const { csrf } = await (await relay(OWNER, 'GET', '/api/v1/auth/session')).json();
  const made = await relay(OWNER, 'POST', '/api/v1/tokens', { body: { name: 'Stream Deck', scopes: ['overlays:read'] }, headers: { 'x-skp-csrf': csrf } });
  assert.equal(made.status, 201);
  const { token } = await made.json();
  assert.match(token, /^skp_pat_/);
  // Straight to this port, and through Relay's proxy (no identity), the token is who is asking.
  const direct = await fetch(`${platform.url}/api/v1/overlays`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(direct.status, 200);
  const proxied = await relay(null, 'GET', '/api/v1/overlays', { headers: { authorization: `Bearer ${token}` } });
  assert.equal(proxied.status, 200);
  // Its scopes, not more.
  assert.equal((await fetch(`${platform.url}/api/v1/users`, { headers: { authorization: `Bearer ${token}` } })).status, 403);
  // The command line's local token.
  assert.equal((await fetch(`${platform.url}/api/v1/system/health`, { headers: signedIn(platform) })).status, 200);
  // The token is the owner's, listed as theirs.
  const listed = await (await relay(OWNER, 'GET', '/api/v1/tokens')).json();
  assert.deepEqual(listed.items.map((x) => x.name), ['Stream Deck']);
  // The account's password and two-factor are Relay Pro's.
  const pw = await relay(OWNER, 'POST', '/api/v1/auth/password', { body: { current: 'x', password: PASSWORD }, headers: { 'x-skp-csrf': csrf } });
  assert.equal(pw.status, 403);
  assert.equal((await pw.json()).type, 'https://skp.dev/errors/managed');
});

// ---- Relay's users, all of them (PUT /api/v1/relay/people) -----------------------------------

const person = (who, over = {}) => ({ id: who.uid, name: who.name, role: who.role, owner: who.owner, ...over });
const NEWCOMER = { uid: '6f1c3a2e-0000-4000-8000-000000000004', name: 'robin', role: 'operator', owner: false };
const RUN = `run-${randomBytes(6).toString('hex')}`;
let seq = 0;
// The header Relay signs for this body: the request, the body's hash, once, in order.
function signPeople(secret, body, over = {}) {
  const iat = Date.now();
  const claims = { v: 1, iat, exp: iat + 30_000, jti: randomBytes(16).toString('base64url'), m: 'PUT', p: PEOPLE_PATH, bh: createHash('sha256').update(body).digest('base64url'), run: RUN, seq: ++seq, ...over };
  const signed = `p1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${signed}.${createHmac('sha256', secret).update(signed).digest('base64url')}`;
}
// Relay itself: straight to this port from this machine, nothing forwarded.
const tell = (platform, secret, users, { claims, header, headers = {}, body = JSON.stringify({ users }), method = 'PUT', path: at = PEOPLE_PATH } = {}) => fetch(`${platform.url}${at}`, {
  method,
  headers: { 'content-type': 'application/json', ...(header === null ? {} : { [PEOPLE_HEADER]: header ?? signPeople(secret, body, claims) }), ...headers },
  body,
});
// Told, and a moment later: what Relay signs next is newer than the list (its time is in ms).
const told = async (platform, secret, users) => {
  const res = await tell(platform, secret, users);
  assert.equal(res.status, 200, 'the list is taken');
  await new Promise((r) => setTimeout(r, 3));
  return res.json();
};
const auditOfNow = async (platform, action) => (await (await fetch(`${platform.url}/api/v1/system/audit?action=${action}&limit=200`, { headers: signedIn(platform) })).json()).items;
const tokenFor = async (relay, who, body) => {
  const { csrf } = await (await relay(who, 'GET', '/api/v1/auth/session')).json();
  const made = await relay(who, 'POST', '/api/v1/tokens', { body, headers: { 'x-skp-csrf': csrf } });
  assert.equal(made.status, 201);
  return { authorization: `Bearer ${(await made.json()).token}` };
};

test('managed mode: no account is made in the Studio\'s Users page (409 managed); people are added in Relay Pro', async (t) => {
  const { platform, relay } = await managed(t);
  const { csrf } = await (await relay(OWNER, 'GET', '/api/v1/auth/session')).json();
  const body = { username: 'vi', password: PASSWORD, role: 'viewer' };
  for (const res of [
    await relay(OWNER, 'POST', '/api/v1/users', { body, headers: { 'x-skp-csrf': csrf } }),
    await fetch(`${platform.url}/api/v1/users`, { method: 'POST', headers: signedIn(platform, { 'content-type': 'application/json' }), body: JSON.stringify(body) }),
  ]) {
    assert.equal(res.status, 409);
    const problem = await res.json();
    assert.equal(problem.type, 'https://skp.dev/errors/managed');
    assert.match(problem.detail, /added in Relay Pro/);
  }
  assert.deepEqual((await usersOf(platform)).map((u) => u.username), ['juan']);
});

test('Relay\'s list of its users: a removed user\'s account is turned off (tokens refused, nothing deleted), a changed role follows at once', async (t) => {
  const { platform, secret, relay } = await managed(t, { options: { heartbeatMs: 100 } });
  for (const who of [OWNER, ADMIN, OPERATOR]) assert.equal((await relay(who, 'GET', '/api/v1/auth/session')).status, 200);
  const adminToken = await tokenFor(relay, ADMIN, { name: 'bot', scopes: ['overlays:read', 'connections:read'] });
  const operatorToken = await tokenFor(relay, OPERATOR, { name: 'deck', scopes: ['overlays:read', 'events:read'] });
  const overlays = (headers) => fetch(`${platform.url}/api/v1/overlays`, { headers }).then((r) => r.status);
  const connections = (headers) => fetch(`${platform.url}/api/v1/connections`, { headers }).then((r) => r.status);
  assert.deepEqual([await overlays(adminToken), await connections(adminToken), await overlays(operatorToken)], [200, 200, 200]);
  // An event stream the operator has open, on their token.
  const stream = await fetch(`${platform.url}/api/v1/events`, { headers: operatorToken });
  assert.equal(stream.status, 200);

  // Relay: alex removed, sam made an operator. Nobody visits.
  const changes = await told(platform, secret, [person(OWNER), person(ADMIN, { role: 'operator' })]);
  assert.deepEqual(changes, { users: 2, disabled: 1, enabled: 0, updated: 1 });
  const users = await usersOf(platform);
  assert.deepEqual(users.map((u) => [u.username, u.role, u.disabled === true]).sort(), [['alex', 'operator', true], ['juan', 'owner', false], ['sam', 'operator', false]], 'the account stays, turned off');

  // The removed user's token, and their open stream: over.
  const refused = await fetch(`${platform.url}/api/v1/overlays`, { headers: operatorToken });
  assert.equal(refused.status, 401);
  assert.match((await refused.json()).detail, /removed/);
  const reader = stream.body.getReader();
  const ended = (async () => { for (;;) if ((await reader.read()).done) return true; })();
  assert.equal(await Promise.race([ended, new Promise((r) => setTimeout(() => r(false), 5000))]), true, 'the stream ends at its next check');
  // Their token is still theirs on file (the owner sees and revokes it), and what they did stays in the audit log.
  const tokens = (await (await fetch(`${platform.url}/api/v1/tokens?all=true`, { headers: signedIn(platform) })).json()).items;
  assert.deepEqual(tokens.map((x) => [x.name, x.user]).sort(), [['bot', 'sam'], ['deck', 'alex']]);
  assert.ok((await auditOfNow(platform, 'token.create')).some((e) => e.actor === 'alex'));
  const disabled = await auditOfNow(platform, 'user.disable');
  assert.deepEqual(disabled.map((e) => [e.actor, e.details.username, e.details.reason]), [['relay-pro', 'alex', 'removed']]);
  // The demoted admin's token: never more than the role has now.
  assert.deepEqual([await overlays(adminToken), await connections(adminToken)], [200, 403]);
  assert.deepEqual((await auditOfNow(platform, 'user.role')).map((e) => [e.details.username, e.details.role]), [['sam', 'operator']]);

  // A header Relay signed for the removed user (one still on its way): refused, and it turns nothing on.
  const late = await relay(OPERATOR, 'GET', '/api/v1/auth/session');
  assert.equal(late.status, 401);
  assert.match((await late.json()).detail, /no longer a Relay Pro user/);
  assert.equal(await overlays(operatorToken), 401);

  // Added again in Relay, the same name: a new Relay id, a new account. Nothing of the old one returns.
  const again = { ...OPERATOR, uid: '6f1c3a2e-0000-4000-8000-0000000000aa' };
  await told(platform, secret, [person(OWNER), person(ADMIN, { role: 'operator' }), person(again)]);
  const back = await (await relay(again, 'GET', '/api/v1/auth/session')).json();
  assert.equal(back.user.username, 'alex-2');
  assert.notEqual(back.user.id, users.find((u) => u.username === 'alex').id);
  assert.equal(await overlays(operatorToken), 401);
  assert.deepEqual((await (await relay(again, 'GET', '/api/v1/tokens')).json()).items, []);
  assert.equal((await usersOf(platform)).find((u) => u.username === 'alex').disabled, true);

  // The same list again changes nothing.
  assert.deepEqual(await told(platform, secret, [person(OWNER), person(ADMIN, { role: 'operator' }), person(again)]), { users: 3, disabled: 0, enabled: 0, updated: 0 });
  // Only Relay's own list turns an account on again: the very user back on it (Relay's database put back).
  assert.deepEqual(await told(platform, secret, [person(OWNER), person(ADMIN), person(OPERATOR), person(again)]), { users: 4, disabled: 0, enabled: 1, updated: 1 });
  assert.deepEqual([await overlays(operatorToken), await connections(adminToken)], [200, 200]);
});

test('Relay\'s list comes from Relay itself only: signed over this request and body, once, in order, never through a proxy', async (t) => {
  const { platform, secret, relay, entries } = await managed(t);
  for (const who of [OWNER, ADMIN, OPERATOR]) await relay(who, 'GET', '/api/v1/auth/session');
  const ownerToken = await tokenFor(relay, OWNER, { name: 'everything' });
  const { csrf } = await (await relay(OWNER, 'GET', '/api/v1/auth/session')).json();
  const list = [person(OWNER)]; // would turn sam and alex off
  const body = JSON.stringify({ users: list });
  const untouched = async (what) => assert.deepEqual((await usersOf(platform)).map((u) => [u.username, u.disabled === true]).sort(), [['alex', false], ['juan', false], ['sam', false]], what);
  const refused = async (res, status, what) => {
    assert.equal(res.status, status, what);
    await untouched(what);
  };

  // Nobody but Relay: no header, the owner signed in, the owner's token, the command line.
  await refused(await tell(platform, secret, list, { header: null }), 401, 'unsigned');
  await refused(await relay(OWNER, 'PUT', PEOPLE_PATH, { body: { users: list }, headers: { 'x-skp-csrf': csrf } }), 401, 'the owner, through Relay\'s proxy');
  await refused(await tell(platform, secret, list, { header: null, headers: ownerToken }), 401, 'the owner\'s API token');
  await refused(await tell(platform, secret, list, { header: null, headers: signedIn(platform) }), 401, 'the command line');
  // Relay's signature, but through a proxy (Relay's own forwards a client's request): refused.
  await refused(await tell(platform, secret, list, { headers: { 'x-forwarded-for': '127.0.0.1' } }), 401, 'forwarded');
  await refused(await tell(platform, secret, list, { headers: { 'x-forwarded-for': '192.168.1.20, 127.0.0.1' } }), 401, 'forwarded twice');
  // (Forwarded without a client named, it is from nobody's network: the LAN-only rule answers first.)
  await refused(await tell(platform, secret, list, { headers: { 'x-forwarded-proto': 'https' } }), 403, 'forwarded (proto)');
  await refused(await relay(OWNER, 'PUT', PEOPLE_PATH, { body: { users: list }, headers: { 'x-skp-csrf': csrf, [PEOPLE_HEADER]: signPeople(secret, body) } }), 401, 'forwarded, with a person\'s identity too');
  // Another secret; an identity header's signature (the same secret, "v1."); a changed payload.
  await refused(await tell(platform, secret, list, { header: signPeople(randomBytes(32), body) }), 401, 'another secret');
  await refused(await tell(platform, secret, list, { header: sign(secret, claimsFor(OWNER, 'PUT', PEOPLE_PATH)) }), 401, 'an identity header');
  await refused(await tell(platform, secret, list, { header: sign(secret, claimsFor(OWNER, 'PUT', PEOPLE_PATH)).replace(/^v1\./, 'p1.') }), 401, 'an identity header renamed');
  const good = signPeople(secret, body);
  const [, , mac] = good.split('.');
  const forgedClaims = Buffer.from(JSON.stringify({ v: 1, iat: Date.now(), exp: Date.now() + 30_000, jti: randomBytes(16).toString('base64url'), m: 'PUT', p: PEOPLE_PATH, bh: createHash('sha256').update(body).digest('base64url'), run: RUN, seq: 9999 })).toString('base64url');
  await refused(await tell(platform, secret, list, { header: `p1.${forgedClaims}.${mac}` }), 401, 'a changed payload');
  // The body is the one that was signed: a list changed on the way is refused.
  await refused(await tell(platform, secret, list, { header: signPeople(secret, JSON.stringify({ users: [person(OWNER), person(ADMIN), person(OPERATOR)] })) }), 401, 'another body');
  await refused(await tell(platform, secret, list, { header: signPeople(secret, body), body: `${body} ` }), 401, 'a body with one more byte');
  // For this request only, and in time.
  await refused(await tell(platform, secret, list, { claims: { p: '/api/v1/users' } }), 401, 'another path');
  await refused(await tell(platform, secret, list, { claims: { m: 'POST' } }), 401, 'another method');
  await refused(await tell(platform, secret, list, { path: `${PEOPLE_PATH}?x=1` }), 401, 'another query');
  const t0 = Date.now();
  await refused(await tell(platform, secret, list, { claims: { iat: t0 - 60_000, exp: t0 - 30_000 } }), 401, 'expired');
  await refused(await tell(platform, secret, list, { claims: { iat: t0 + 60_000, exp: t0 + 90_000 } }), 401, 'from the future');
  await refused(await tell(platform, secret, list, { claims: { iat: t0, exp: t0 + 3_600_000 } }), 401, 'valid for an hour');
  await refused(await tell(platform, secret, list, { claims: { bh: undefined } }), 401, 'no body hash');
  await refused(await tell(platform, secret, list, { claims: { seq: 0 } }), 401, 'no order');
  assert.equal((await tell(platform, secret, list, { method: 'POST' })).status, 405);

  // A list that isn't one, even signed: empty, no owner, two owners, an operator owner, someone twice, junk.
  const everyone = [person(OWNER), person(ADMIN), person(OPERATOR)];
  for (const [what, bad] of [
    ['empty', JSON.stringify({ users: [] })],
    ['no list', JSON.stringify({})],
    ['not JSON', 'users'],
    ['an array', JSON.stringify(everyone)],
    ['no owner', JSON.stringify({ users: [person(ADMIN), person(OPERATOR)] })],
    ['no owner at all', JSON.stringify({ users: [person(OWNER, { owner: false })] })],
    ['two owners', JSON.stringify({ users: [person(OWNER), person(ADMIN, { owner: true })] })],
    ['an operator owner', JSON.stringify({ users: [person(OPERATOR, { owner: true })] })],
    ['someone twice', JSON.stringify({ users: [person(OWNER), person(ADMIN), person(ADMIN)] })],
    ['an unknown role', JSON.stringify({ users: [person(OWNER), person(ADMIN, { role: 'owner' })] })],
    ['no id', JSON.stringify({ users: [person(OWNER), { name: 'x', role: 'admin', owner: false }] })],
    ['no name', JSON.stringify({ users: [person(OWNER), person(ADMIN, { name: '' })] })],
    ['not a user', JSON.stringify({ users: [person(OWNER), null] })],
  ]) {
    const res = await tell(platform, secret, null, { body: bad });
    assert.equal(res.status, 422, what);
    assert.match((await res.json()).detail, /nothing was changed/, what);
    await untouched(what);
    assert.throws(() => parsePeople(Buffer.from(bad)), what);
  }
  await refused(await tell(platform, secret, null, { body: JSON.stringify({ users: Array.from({ length: 12_000 }, (_, i) => ({ id: `u-${i}`, name: `user-number-${i}-with-a-long-name-to-fill-the-list`, role: 'operator', owner: i === 0 })) }) }), 413, 'too large');

  // A good one is taken once; the same request again is a replay, and an older list never follows a newer.
  const early = { header: signPeople(secret, JSON.stringify({ users: everyone })), body: JSON.stringify({ users: everyone }) };
  const once = { header: signPeople(secret, JSON.stringify({ users: everyone })), body: JSON.stringify({ users: everyone }) };
  assert.equal((await tell(platform, secret, null, once)).status, 200);
  await refused(await tell(platform, secret, null, once), 401, 'replayed');
  const stale = await tell(platform, secret, null, early);
  assert.equal(stale.status, 409, 'an older list after a newer one');
  // Another start of Relay counts from one again.
  assert.equal((await tell(platform, secret, everyone, { claims: { run: 'another-run-of-relay', seq: 1 } })).status, 200);
  await untouched('after all of it');
  // In the log: why, never the header.
  for (const reason of ['unsigned', 'not-from-relay', 'signature', 'another-body', 'another-request', 'expired', 'bad-time', 'malformed', 'replayed', 'stale']) {
    assert.ok(entries.some((e) => /refused a list of Relay Pro's users/.test(e.msg) && e.context.reason === reason), reason);
  }
  assert.ok(!JSON.stringify(entries).includes(good) && !JSON.stringify(entries).includes(once.header), 'the header itself is never logged');

  // Not from another machine, even with the signature (the request as the server hands it over).
  const relayId = createRelayIdentity({ file: '/unused', read: () => secret });
  const req = (remoteAddress, headers = {}) => ({ method: 'PUT', url: PEOPLE_PATH, socket: { remoteAddress }, client: { ip: remoteAddress, proxied: false }, headers: { [PEOPLE_HEADER]: signPeople(secret, body), ...headers } });
  assert.equal(relayId.people.admit(req('192.168.1.20')).reason, 'not-from-relay');
  assert.equal(relayId.people.admit(req('::ffff:198.51.100.7')).reason, 'not-from-relay');
  assert.equal(relayId.people.admit(req('127.0.0.1', { via: '1.1 proxy' })).reason, 'not-from-relay');
  assert.ok(relayId.people.admit(req('::ffff:127.0.0.1')).claims);
});

test('outside managed mode there is no such route', async (t) => {
  const { platform, secret } = await managed(t, { managedMode: false });
  assert.equal((await tell(platform, secret, [person(OWNER)])).status, 404);
});

test('the later word wins: a header older than the list is read as the list has it; one newer names a user added since', async (t) => {
  const { platform, secret, relay } = await managed(t);
  for (const who of [OWNER, ADMIN]) await relay(who, 'GET', '/api/v1/auth/session');
  const before = Date.now() - 2000;
  const older = { iat: before, exp: before + 30_000 };
  await told(platform, secret, [person(OWNER), person(ADMIN, { role: 'operator' })]);

  // Signed before the list, arriving after it: the admin it names is an operator now…
  const sam = await (await relay(ADMIN, 'GET', '/api/v1/auth/session', { claims: older })).json();
  assert.equal(sam.role, 'operator');
  assert.equal((await usersOf(platform)).find((u) => u.username === 'sam').role, 'operator', 'and stays one');
  // …a user who was removed and had never been here gets no account from it…
  assert.equal((await relay(OPERATOR, 'GET', '/api/v1/auth/session', { claims: older })).status, 401);
  assert.ok(!(await usersOf(platform)).some((u) => u.username === 'alex'));
  // …and an old claim to be the owner moves nothing.
  assert.equal((await (await relay({ ...ADMIN, owner: true }, 'GET', '/api/v1/auth/session', { claims: older })).json()).role, 'operator');
  assert.equal((await usersOf(platform)).find((u) => u.username === 'juan').role, 'owner');

  // Signed after the list: Relay's newer word. A user added since has their account at once.
  const robin = await relay(NEWCOMER, 'GET', '/api/v1/auth/session');
  assert.equal(robin.status, 200);
  assert.equal((await robin.json()).role, 'operator');
  // A list read before that (one the request overtook) doesn't turn them off; the next one, which
  // Relay read later, decides.
  const overtaken = JSON.stringify({ users: [person(OWNER), person(ADMIN, { role: 'operator' })] });
  assert.equal((await tell(platform, secret, null, { body: overtaken, header: signPeople(secret, overtaken, { iat: before + 1000, exp: before + 31_000 }) })).status, 200);
  assert.equal((await usersOf(platform)).find((u) => u.username === 'robin').disabled, undefined);
  await new Promise((r) => setTimeout(r, 3));
  await told(platform, secret, [person(OWNER), person(ADMIN, { role: 'operator' })]);
  assert.equal((await usersOf(platform)).find((u) => u.username === 'robin').disabled, true);
  // Off stays off for any header, however new: only Relay's list turns an account on.
  assert.equal((await relay(NEWCOMER, 'GET', '/api/v1/auth/session')).status, 401);
  assert.equal((await relay({ ...NEWCOMER, role: 'admin', owner: true }, 'GET', '/api/v1/auth/session')).status, 401);
  assert.equal((await usersOf(platform)).find((u) => u.username === 'juan').role, 'owner');
});

test('the owner and the break-glass sign-in: never turned off by a list; when Relay\'s owner changes, the new one is the owner here at once', async (t) => {
  const { platform, secret, relay } = await managed(t);
  for (const who of [OWNER, OPERATOR]) await relay(who, 'GET', '/api/v1/auth/session');
  const setPassword = async (username) => assert.equal((await fetch(`${platform.url}/api/v1/users/${username}`, { method: 'PATCH', headers: signedIn(platform, { 'content-type': 'application/json' }), body: JSON.stringify({ password: PASSWORD }) })).status, 200);
  const login = (username) => fetch(`${platform.url}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: PASSWORD }) });
  await setPassword('juan');
  const session = await login('juan');
  assert.equal(session.status, 200);
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const ownerToken = await tokenFor(relay, OWNER, { name: 'everything' });

  // A list that leaves the owner out names no owner at all, or another: without one it is refused whole.
  assert.equal((await tell(platform, secret, [person(OPERATOR)])).status, 422);
  assert.equal((await fetch(`${platform.url}/api/v1/auth/session`, { headers: { cookie } })).status, 200);
  // The owner on the list: their account, password and break-glass session are as they were.
  await told(platform, secret, [person(OWNER), person(OPERATOR)]);
  assert.equal((await fetch(`${platform.url}/api/v1/auth/session`, { headers: { cookie } })).status, 200);
  assert.equal((await login('juan')).status, 200);

  // Relay's first admin is removed; sam, who never opened the Studio, is the earliest admin now.
  const sam = { ...ADMIN, owner: true };
  await told(platform, secret, [person(sam), person(OPERATOR)]);
  const users = await usersOf(platform);
  assert.deepEqual(users.map((u) => [u.username, u.role, u.disabled === true]).sort(), [['alex', 'operator', false], ['juan', 'admin', true], ['sam', 'owner', false]], 'one owner, Relay\'s; the one removed is turned off');
  // The removed owner: no session, no token, no sign-in.
  assert.equal((await fetch(`${platform.url}/api/v1/auth/session`, { headers: { cookie } })).status, 401);
  assert.equal((await fetch(`${platform.url}/api/v1/overlays`, { headers: ownerToken })).status, 401);
  assert.equal((await login('juan')).status, 403);
  // The new owner's break-glass: a password set on the machine, then the sign-in from the local network.
  await setPassword('sam');
  const glass = await login('sam');
  assert.equal(glass.status, 200);
  assert.equal((await glass.json()).user.role, 'owner');
  assert.equal((await (await relay(sam, 'GET', '/api/v1/auth/session')).json()).role, 'owner');
});

test('accounts that are not Relay\'s are never touched; Overlay\'s owner from before becomes Relay\'s owner\'s, and the account they had is turned off', async (t) => {
  const root = tempDir(t);
  const env = { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1', SKP_TRUST_PROXY: '127.0.0.1' };
  const { log } = memoryLogger();
  // Overlay on its own first: an owner and a viewer with a token of their own.
  const standalone = await startPlatform(loadConfig({ argv: ['--port', '0'], env }), { log, scrypt: { N: 1024 } });
  const made = await fetch(`${standalone.url}/api/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: standalone.auth.setupCode, username: 'boss', password: PASSWORD }) });
  const ownerId = (await made.json()).user.id;
  const cookie = made.headers.get('set-cookie').split(';')[0];
  const { csrf } = await (await fetch(`${standalone.url}/api/v1/auth/session`, { headers: { cookie } })).json();
  await fetch(`${standalone.url}/api/v1/users`, { method: 'POST', headers: signedIn(standalone, { 'content-type': 'application/json' }), body: JSON.stringify({ username: 'vi', password: PASSWORD, role: 'viewer' }) });
  const viLogin = await fetch(`${standalone.url}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vi', password: PASSWORD }) });
  const vi = await viLogin.json();
  const viToken = await (await fetch(`${standalone.url}/api/v1/tokens`, { method: 'POST', headers: { cookie: viLogin.headers.get('set-cookie').split(';')[0], 'x-skp-csrf': vi.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'wall' }) })).json();
  const bossToken = await (await fetch(`${standalone.url}/api/v1/tokens`, { method: 'POST', headers: { cookie, 'x-skp-csrf': csrf, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'boss bot', scopes: ['overlays:read'] }) })).json();
  await standalone.stop();

  // Then inside Relay Pro. sam, an admin, opens the Studio and makes a token before Relay's owner ever does.
  const secret = randomBytes(32);
  const file = path.join(root, 'relay-identity.key');
  writeFileSync(file, secret.toString('hex'), { mode: 0o600 });
  const platform = await startPlatform(loadConfig({ argv: ['--port', '0'], env: { ...env, SKP_RELAY_IDENTITY_FILE: file } }), { log, scrypt: { N: 1024 } });
  defer(t, () => platform.stop());
  const relay = (who, method, p, { body, headers = {} } = {}) => fetch(`${platform.url}${p}`, { method, headers: { 'x-forwarded-for': '192.168.1.20', [IDENTITY_HEADER]: sign(secret, claimsFor(who, method, p)), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const samToken = await tokenFor(relay, ADMIN, { name: 'sam bot', scopes: ['overlays:read'] });
  const works = (token) => fetch(`${platform.url}/api/v1/overlays`, { headers: token.authorization ? token : { authorization: `Bearer ${token.token}` } }).then((r) => r.status);
  assert.deepEqual([await works(viToken), await works(bossToken), await works(samToken)], [200, 200, 200]);

  // Relay's list without anyone Overlay made itself: vi and boss are not Relay's, and stay as they are.
  await told(platform, secret, [person(OWNER), person(ADMIN)]);
  let users = await usersOf(platform);
  assert.deepEqual(users.map((u) => [u.username, u.role, u.disabled === true]).sort(), [['juan', 'owner', false], ['sam', 'admin', false], ['vi', 'viewer', false]], 'the owner from before is Relay\'s owner\'s account, under Relay\'s name');
  assert.equal(users.find((u) => u.role === 'owner').id, ownerId);
  assert.deepEqual([await works(viToken), await works(bossToken), await works(samToken)], [200, 200, 200]);

  // Had sam become Relay's owner instead, while Overlay's owner was still its own: the owner's
  // account is sam's from then on, and the one sam had is turned off with its token.
  await platform.stop();
  const again = tempDir(t);
  const env2 = { ...env, SKP_DATA_DIR: path.join(again, 'data'), SKP_CONFIG_DIR: path.join(again, 'config') };
  const first = await startPlatform(loadConfig({ argv: ['--port', '0'], env: env2 }), { log, scrypt: { N: 1024 } });
  await fetch(`${first.url}/api/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: first.auth.setupCode, username: 'boss', password: PASSWORD }) });
  await first.stop();
  const second = await startPlatform(loadConfig({ argv: ['--port', '0'], env: { ...env2, SKP_RELAY_IDENTITY_FILE: file } }), { log, scrypt: { N: 1024 } });
  defer(t, () => second.stop());
  const relay2 = (who, method, p, { body, headers = {} } = {}) => fetch(`${second.url}${p}`, { method, headers: { 'x-forwarded-for': '192.168.1.20', [IDENTITY_HEADER]: sign(secret, claimsFor(who, method, p)), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const oldToken = await tokenFor(relay2, ADMIN, { name: 'sam bot', scopes: ['overlays:read'] });
  await told(second, secret, [person({ ...ADMIN, owner: true })]);
  users = await usersOf(second);
  assert.deepEqual(users.map((u) => [u.role, u.disabled === true]).sort(), [['admin', true], ['owner', false]]);
  assert.equal((await fetch(`${second.url}/api/v1/overlays`, { headers: oldToken })).status, 401, 'nothing of the account they had outlives them');
  assert.equal((await (await relay2({ ...ADMIN, owner: true }, 'GET', '/api/v1/auth/session')).json()).role, 'owner');
});
