// Inside Relay Max (SKP_RELAY_EDITION=max, which Relay sets), the overlays are shared with the
// video engine that runs on the same machine, with nothing to set: this platform's own port on
// loopback is always an address (addresses.builtin), and the URLs use it while no other is known.
// With a local network or a public address, those are what an app on another machine gets, as
// before, and builtin is only beside them. Inside Relay Pro and on its own, nothing changes: no
// builtin address, and without a local network address the warning that says what to set.
// Against a pretend Relay on 127.0.0.1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { shareBase, startPlatform } from '../src/app.js';
import { ConfigError, loadConfig } from '../src/config.js';
import { addressesFor, resourcesOf } from '../src/connectors/defs/ctd-multistream-hub.js';
import { until } from './connector-helpers.js';
import { startFakeMultistream } from './fixtures/fake-multistream.mjs';
import { defer, FIXTURE_TEMPLATES, memoryLogger, signedIn, tempDir } from './helpers.js';

const CHAT = { id: 'com.dprtmnt.chat', version: '1.0.0' };
const LAN = 'http://nas.home.arpa:4848';
const PUBLIC = 'https://overlay.example.com';
const LOOP = 'http://127.0.0.1:4848';

const env = (more = {}) => loadConfig({ argv: [], env: { SKP_DATA_DIR: '/nonexistent/data', SKP_CONFIG_DIR: '/nonexistent/config', ...more } });

test('SKP_RELAY_EDITION: pro or max, as Relay sets it; not set on its own; anything else is refused', () => {
  assert.equal(env({ SKP_RELAY_EDITION: 'max' }).relayEdition, 'max');
  assert.equal(env({ SKP_RELAY_EDITION: 'pro' }).relayEdition, 'pro');
  assert.equal('relayEdition' in env(), false);
  assert.equal('relayEdition' in env({ SKP_RELAY_EDITION: '' }), false);
  assert.throws(() => env({ SKP_RELAY_EDITION: 'ultra' }), (err) => err instanceof ConfigError && /SKP_RELAY_EDITION must be one of pro, max/.test(err.message));
});

test('the address apps are given: Relay Pro and CTD Overlay on its own are as they were, with no builtin address', () => {
  for (const edition of [undefined, 'pro']) {
    const at = (config) => shareBase({ ...config, ...(edition ? { relayEdition: edition } : {}) }, { scheme: 'http', port: 4848 });
    assert.deepEqual(at({ hosts: ['nas.home.arpa'], exposure: 'lan' }), { url: LAN, addresses: { local: LAN, default: 'local' } });
    assert.deepEqual(at({ hosts: ['nas.home.arpa'], exposure: 'public', publicUrl: PUBLIC }), { url: PUBLIC, addresses: { local: LAN, public: PUBLIC, default: 'public' } });
    // No address on the local network: nothing is shared, and the reason says what to set.
    const none = at({ hosts: [], exposure: 'lan' });
    assert.deepEqual(Object.keys(none), ['problem']);
    assert.match(none.problem, /SKP_HOSTS/);
    assert.deepEqual(Object.keys(at({ hosts: ['nas.home.arpa'], exposure: 'local' })), ['problem']);
    const only = at({ hosts: [], exposure: 'local', publicUrl: PUBLIC });
    assert.deepEqual([only.url, only.addresses], [PUBLIC, { public: PUBLIC, default: 'public' }]);
    assert.ok(!JSON.stringify([none, only]).includes('127.0.0.1'));
  }
});

test('the address apps are given in Relay Max: loopback for the engine on this machine, and never in place of a local network or public address', () => {
  const at = (config, port = 4848) => shareBase({ ...config, relayEdition: 'max' }, { scheme: 'http', port });
  // Nothing set (SKP_HOSTS names no address on the local network): shared all the same, on loopback.
  const none = at({ hosts: [], exposure: 'lan' });
  assert.deepEqual([none.url, none.addresses, none.problem], [LOOP, { builtin: LOOP, default: 'builtin' }, undefined]);
  assert.match(none.localProblem, /SKP_HOSTS/, 'what OBS on another computer would need is still known');
  // Answering on this computer only: the same.
  assert.deepEqual(at({ hosts: ['nas.home.arpa'], exposure: 'local' }).addresses, { builtin: LOOP, default: 'builtin' });
  // The platform's own port, whatever it is.
  assert.equal(at({ hosts: [], exposure: 'lan' }, 4999).url, 'http://127.0.0.1:4999');
  // An address on the local network is known: that is what apps get; loopback is only beside it.
  assert.deepEqual(at({ hosts: ['nas.home.arpa'], exposure: 'lan' }), { url: LAN, addresses: { local: LAN, builtin: LOOP, default: 'local' } });
  // A public one too: the public one, as ever.
  assert.deepEqual(at({ hosts: ['nas.home.arpa'], exposure: 'public', publicUrl: PUBLIC }), { url: PUBLIC, addresses: { local: LAN, public: PUBLIC, builtin: LOOP, default: 'public' } });
  const only = at({ hosts: [], exposure: 'local', publicUrl: PUBLIC });
  assert.deepEqual([only.url, only.addresses], [PUBLIC, { public: PUBLIC, builtin: LOOP, default: 'public' }]);
});

test('each resource says which address is the engine\'s own, under its own name: an app elsewhere never reads loopback as its address', () => {
  const item = { id: 'ovl_2', slug: 'y', template: { id: 'com.a.b' }, scenes: [{ id: 'brb', name: 'BRB' }, { id: 'pov', name: 'POV' }], canvases: [{ id: 'h', kind: 'landscape', width: 1920, height: 1080, url: `${LAN}/o/y?key=k` }] };
  // A local network address is known: every URL is at it. local and public are what they were.
  const both = { local: LAN, builtin: LOOP, default: 'local' };
  const [r] = resourcesOf(item, 'p1', { addresses: both });
  assert.equal(r.url, `${LAN}/o/y?key=k`);
  assert.deepEqual(r.meta.addresses, both);
  assert.ok(!JSON.stringify(r).includes(`${LOOP}/`), 'no URL at loopback');
  assert.deepEqual(addressesFor({ local: LAN, public: PUBLIC, builtin: LOOP, default: 'public' }, `${PUBLIC}/o/y`), { addresses: { local: LAN, public: PUBLIC, builtin: LOOP, default: 'public' } });
  // Only loopback is known: the URLs are at it, and it is named builtin, never local.
  const alone = { builtin: LOOP, default: 'builtin' };
  const [l] = resourcesOf({ ...item, canvases: [{ ...item.canvases[0], url: `${LOOP}/o/y?key=k` }] }, 'p1', { addresses: alone });
  assert.deepEqual(l.meta.addresses, alone);
  assert.deepEqual(l.meta.scenes.map((s) => s.url), [`${LOOP}/o/y?key=k&scene=brb`, `${LOOP}/o/y?key=k&scene=pov`]);
  // Left out when it isn't an origin, or when it is called the default and isn't there.
  assert.deepEqual(addressesFor({ local: LAN, builtin: `${LOOP}/x`, default: 'local' }, `${LAN}/o/y`), { addresses: { local: LAN, default: 'local' } });
  assert.deepEqual(addressesFor({ local: LAN, builtin: 'file:///etc', default: 'local' }, `${LAN}/o/y`), { addresses: { local: LAN, default: 'local' } });
  assert.deepEqual(addressesFor({ local: LAN, default: 'builtin' }, `${LAN}/o/y`), {});
  assert.deepEqual(addressesFor({ builtin: LOOP, default: 'builtin' }, `${LAN}/o/y`), {});
  // Without it, exactly what was sent before.
  assert.deepEqual(addressesFor({ local: LAN, default: 'local' }, `${LAN}/o/y`), { addresses: { local: LAN, default: 'local' } });
});

// A platform with one overlay for every connection, connected to a pretend Relay.
async function shared(t, more) {
  const ms = await startFakeMultistream();
  defer(t, () => ms.close());
  const root = tempDir(t);
  const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1', ...more } });
  const platform = await startPlatform(config, { log: memoryLogger().log, templateDirs: [FIXTURE_TEMPLATES], connectors: { random: () => 0.5 } });
  defer(t, () => platform.stop());
  const H = signedIn(platform, { 'content-type': 'application/json' });
  platform.overlays.create({ slug: 'chat', template: CHAT, settings: {}, connections: 'all' });
  const made = await fetch(`${platform.url}/api/v1/connections`, { method: 'POST', headers: H, body: JSON.stringify({ connector: 'ctd-multistream', config: { baseUrl: `${ms.url}/api/v1` }, secrets: { token: ms.addToken({ profileId: 'p-dprtmnt' }) } }) });
  assert.equal(made.status, 201);
  const conn = await made.json();
  const get = () => platform.connectors.get(conn.id);
  const last = () => ms.registrations.filter((r) => r.appId === 'ctd-overlay-dprtmnt').at(-1)?.body;
  await until(() => last() && get().info?.hub?.status === 'shared', 8000, 'registered');
  const info = await (await fetch(`${platform.url}/api/v1/system/info`, { headers: H })).json();
  return { platform, get, last, info, port: new URL(platform.url).port };
}

test('Relay Max with no address on the local network: the overlays are shared on loopback at the platform\'s own port, and no warning asks for SKP_HOSTS', { timeout: 60000 }, async (t) => {
  // As a tester's server had it: SKP_HOSTS names an address, but none on the local network.
  const { platform, get, last, info, port } = await shared(t, { SKP_RELAY_EDITION: 'max', SKP_HOSTS: '203.0.113.10:4850' });
  const loop = `http://127.0.0.1:${port}`;
  const addresses = { builtin: loop, default: 'builtin' };
  assert.equal(last().baseUrl, loop);
  assert.equal(last().resources.length, 2);
  const key = platform.overlays.key('chat');
  for (const r of last().resources) {
    assert.ok(r.url.startsWith(`${loop}/o/chat?key=${key}`), 'a URL the engine on this machine can open');
    assert.deepEqual(r.meta.addresses, addresses);
  }
  assert.deepEqual(get().info.hub, { appId: 'ctd-overlay-dprtmnt', status: 'shared', overlays: 1, resources: 2, addresses, at: get().info.hub.at });
  assert.deepEqual(get().health.warnings, []);
  assert.equal(info.appAddresses.builtin, loop);
  assert.equal(info.appAddresses.default, 'builtin');
});

test('Relay Max with a local network address: an app on another machine gets that one, never loopback', { timeout: 60000 }, async (t) => {
  const { get, last, port } = await shared(t, { SKP_RELAY_EDITION: 'max', SKP_HOSTS: 'nas.home.arpa:4850' });
  const addresses = { local: 'http://nas.home.arpa:4850', builtin: `http://127.0.0.1:${port}`, default: 'local' };
  assert.equal(last().baseUrl, 'http://nas.home.arpa:4850');
  for (const r of last().resources) {
    assert.ok(r.url.startsWith('http://nas.home.arpa:4850/o/chat?key='), r.url);
    assert.ok(r.meta.scenes === undefined || r.meta.scenes.every((s) => s.url.startsWith('http://nas.home.arpa:4850/')));
    assert.deepEqual(r.meta.addresses, addresses);
  }
  assert.deepEqual(get().health.warnings, []);
});

test('Relay Pro with nothing set is as it was: no overlay URL is shared, and the warning says what to set', { timeout: 60000 }, async (t) => {
  const cases = [
    [{ SKP_RELAY_EDITION: 'pro', SKP_HOSTS: '203.0.113.10:4850' }, /^The OBS plugin sees no overlay URLs: SKP_HOSTS names no address on the local network/],
    [{}, /^The OBS plugin sees no overlay URLs: .*set SKP_HOSTS/],
  ];
  for (const [more, warning] of cases) {
    const { get, last, info } = await shared(t, more);
    assert.deepEqual(last().resources, []);
    assert.equal(last().baseUrl, undefined);
    assert.deepEqual(get().info.hub, { appId: 'ctd-overlay-dprtmnt', status: 'shared', overlays: 0, resources: 0, at: get().info.hub.at });
    assert.ok(get().health.warnings.some((w) => warning.test(w)), JSON.stringify(get().health.warnings));
    assert.deepEqual(Object.keys(info.appAddresses), ['problem']);
    assert.ok(!JSON.stringify([last(), info.appAddresses]).includes('127.0.0.1:'));
  }
});
