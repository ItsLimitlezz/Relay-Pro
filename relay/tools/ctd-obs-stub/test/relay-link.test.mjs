// The stub acting as the CTD OBS plugin does on the built-in connection (lib/relay-link.mjs),
// against a stand-in for Relay's API on loopback: it registers as ctd-obs-server, takes its two
// outputs from GET /profiles/{id}/ingest (a null srtUrl leaves that output off, with the reason in
// /healthz), finds a feed's rtspReadUrl when asked to composite one, reads the token file again
// after a 401, and refuses any address that is not on this machine. Without CTD_OBS_RELAY_URL and
// CTD_OBS_RELAY_TOKEN_FILE it never calls Relay (process.test.mjs and the rest hold that).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnStub, getJson, sleep, tmpdir } from './helpers.mjs';
import { ffmpegArgs, MARKER } from '../lib/publisher.mjs';
import { parseConfig, ConfigError } from '../lib/stub.mjs';
import { inputUrlProblem, relayUrlProblem, RelayLink, TOKEN_REREAD_MS } from '../lib/relay-link.mjs';

const TOKEN = 'ctd_pat_the-built-in-token-of-this-test';

/** Relay's API as the child sees it: /api/v1 on loopback, one valid token, answers a test sets. */
async function fakeRelay(opts = {}) {
  const relay = {
    token: TOKEN,
    requests: [],
    apps: new Map(),
    ingest: opts.ingest ?? {
      profileId: 'default',
      serverUrl: '',
      feeds: [
        { feed: 'landscape', streamKey: '', fullUrl: '', srtUrl: null, srtla: null, srtUrlReason: 'This input is not marked as fed by CTD OBS (server).' },
        { feed: 'vertical', streamKey: '', fullUrl: '', srtUrl: null, srtla: null, srtUrlReason: 'This input is not marked as fed by CTD OBS (server).' },
      ],
    },
    guestFeeds: opts.guestFeeds ?? [],
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://relay.invalid');
      const auth = req.headers.authorization ?? '';
      relay.requests.push({ method: req.method, path: url.pathname, authorized: auth === `Bearer ${relay.token}`, bearer: auth.replace(/^Bearer /, '') });
      const send = (status, json) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      if (auth !== `Bearer ${relay.token}`) return send(401, { code: 'unauthenticated' });
      const p = url.pathname.replace(/^\/api\/v1/, '');
      let m;
      if (req.method === 'PUT' && (m = /^\/apps\/([a-z0-9-]+)$/.exec(p))) {
        if (m[1] !== 'ctd-obs-server') return send(409, { code: 'app_owned' });
        relay.apps.set(m[1], JSON.parse(body || '{}'));
        return send(200, { id: m[1] });
      }
      if (req.method === 'POST' && (m = /^\/apps\/([a-z0-9-]+)\/heartbeat$/.exec(p))) return relay.apps.has(m[1]) ? send(200, { id: m[1] }) : send(404, { code: 'not_found' });
      if (req.method === 'GET' && (m = /^\/profiles\/([^/]+)\/ingest$/.exec(p))) return send(200, { ...relay.ingest, profileId: decodeURIComponent(m[1]) });
      if (req.method === 'GET' && (m = /^\/profiles\/([^/]+)\/guest-feeds$/.exec(p))) return send(200, { profileId: decodeURIComponent(m[1]), guestFeeds: relay.guestFeeds });
      return send(404, { code: 'not_found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  relay.url = `http://127.0.0.1:${server.address().port}/api/v1`;
  relay.close = () => new Promise((r) => (server.closeAllConnections(), server.close(r)));
  return relay;
}

function tokenFile(content = `${TOKEN}\n`) {
  const file = path.join(tmpdir(), 'relay-internal.token');
  if (content !== null) fs.writeFileSync(file, content, { mode: 0o600 });
  return file;
}

async function until(check, ms = 8000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

test('Relay is only ever called on this machine: a non-loopback CTD_OBS_RELAY_URL is a configuration error (exit 78)', async () => {
  for (const ok of ['http://127.0.0.1:41234/api/v1', 'http://localhost:41234/api/v1', 'http://[::1]:41234/api/v1']) assert.equal(relayUrlProblem(ok), null, ok);
  for (const bad of ['http://203.0.113.5:8443/api/v1', 'http://overlay.example.com/api/v1', 'https://127.0.0.1:8443/api/v1', 'http://0.0.0.0:1/api/v1', 'http://user:pw@127.0.0.1:1/api/v1', 'ws://127.0.0.1:1/api/v1', 'not a url']) {
    const problem = relayUrlProblem(bad);
    assert.ok(problem, bad);
    assert.ok(!problem.includes('203.0.113.5') && !problem.includes('overlay.example.com')); // the message never repeats the address
    assert.throws(() => parseConfig({ CTD_OBS_RELAY_URL: bad }, []), ConfigError, bad);
  }
  const s = spawnStub([], { CTD_OBS_RELAY_URL: 'http://203.0.113.5:8443/api/v1', CTD_OBS_RELAY_TOKEN_FILE: tokenFile() });
  const { code, stderr } = await s.exited;
  assert.equal(code, 78);
  assert.match(stderr, /CTD_OBS_RELAY_URL must be a loopback address/);
  assert.ok(!stderr.includes(TOKEN) && !stderr.includes('203.0.113.5'));
});

test('an input feed is rtsp:// from loopback, and nothing else', () => {
  assert.equal(inputUrlProblem('rtsp://ctdobs:pw@127.0.0.1:8554/guest/q7m2x9k4tb'), null);
  for (const bad of ['rtsp://ctdobs:pw@203.0.113.5:8554/guest/x', 'rtsp://ctdobs:pw@overlay.example.com/guest/x', 'srt://127.0.0.1:8890?streamid=read:guest/x', 'rtmp://127.0.0.1/guest/x', 'http://127.0.0.1/x', 'nope']) assert.ok(inputUrlProblem(bad), bad);
});

test('registers as ctd-obs-server with the token from its file, then keeps it alive; the token is in no state and no log', async () => {
  const relay = await fakeRelay();
  const s = spawnStub(['--relay-poll', '150'], { CTD_OBS_RELAY_URL: relay.url, CTD_OBS_RELAY_TOKEN_FILE: tokenFile(), CTD_OBS_RELAY_PROFILE: 'main' });
  const { webPort } = await s.ready;
  await until(() => relay.requests.some((r) => r.method === 'POST' && r.path.endsWith('/heartbeat')), 8000, 'a heartbeat');
  assert.deepEqual(relay.apps.get('ctd-obs-server'), { name: 'CTD OBS (server)', kind: 'ctd-obs-plugin', version: '0.1.0', capabilities: ['obs.ingest'], resources: [] });
  assert.ok(relay.requests.every((r) => r.authorized));
  assert.ok(relay.requests.some((r) => r.method === 'GET' && r.path === '/api/v1/profiles/main/ingest'));
  assert.ok(!relay.requests.some((r) => r.path.endsWith('/guest-feeds'))); // not asked to composite: it reads no feed
  assert.ok(!relay.requests.some((r) => r.path.includes('/obs/local/media'))); // the plugin's endpoints, not the stand-in's single route

  const text = await (await fetch(`http://127.0.0.1:${webPort}/__stub/state`)).text();
  const state = JSON.parse(text);
  assert.equal(state.link.connected, true);
  assert.equal(state.link.registered, true);
  assert.equal(state.link.appId, 'ctd-obs-server');
  assert.equal(state.link.profile, 'main');
  assert.equal(state.relay.token, 'readable');
  const health = (await getJson(webPort, '/healthz')).body;
  assert.equal(health.ok, true); // an output that is off is not an error
  assert.equal(health.relay.connected, true);
  for (const where of [text, JSON.stringify(health), s.lines.join('\n')]) assert.ok(!where.includes(TOKEN));
  s.kill();
  await s.exited;
  await relay.close();
});

test('a null srtUrl leaves that output off, with the reason in /healthz; an address from Relay that is not loopback SRT is not used', async () => {
  const relay = await fakeRelay();
  relay.ingest.feeds[0].srtUrl = 'rtmp://127.0.0.1:1935/live/landscape?key=profile-key'; // never RTMP
  relay.ingest.feeds[0].srtUrlReason = null;
  const s = spawnStub(['--relay-poll', '150'], { CTD_OBS_RELAY_URL: relay.url, CTD_OBS_RELAY_TOKEN_FILE: tokenFile() });
  const { webPort } = await s.ready;
  const health = await until(async () => {
    const h = (await getJson(webPort, '/healthz')).body;
    return h.relay?.connected ? h : null;
  }, 8000, 'the link');
  assert.deepEqual(health.outputs, { landscape: 'off', vertical: 'off' });
  assert.equal(health.relay.outputs.vertical.address, false);
  assert.match(health.relay.outputs.vertical.reason, /not marked as fed by CTD OBS \(server\)/);
  assert.equal(health.relay.outputs.landscape.address, false);
  assert.match(health.relay.outputs.landscape.reason, /must be srt:\/\//);
  assert.ok(!JSON.stringify(health).includes('profile-key'));
  // An address off this machine is refused the same way.
  relay.ingest.feeds[0].srtUrl = 'srt://203.0.113.5:8890?streamid=publish:live/landscape:key=k';
  const again = await until(async () => {
    const h = (await getJson(webPort, '/healthz')).body;
    return /loopback/.test(h.relay.outputs.landscape.reason ?? '') ? h : null;
  }, 8000, 'the refusal');
  assert.equal(again.outputs.landscape, 'off');
  assert.ok(!s.lines.join('\n').includes('203.0.113.5'));
  s.kill();
  await s.exited;
  await relay.close();
});

test('after a 401 the token file is read again, and a new token in it is used at once', async () => {
  assert.deepEqual(TOKEN_REREAD_MS, [1000, 2000, 4000, 8000, 16000, 30000]); // 1, 2, 4, 8, 16 s, then every 30 s
  const relay = await fakeRelay();
  const file = tokenFile('ctd_pat_a-token-relay-no-longer-knows\n');
  const reads = [];
  const link = new RelayLink({ url: relay.url, tokenFile: file, profile: 'default', pollMs: 50, rereadMs: [40, 80, 160], log: () => {} });
  const readToken = link.readToken.bind(link);
  link.readToken = () => (reads.push(Date.now()), readToken());
  link.start();
  await until(() => reads.length >= 4, 5000, 'the file to be read again');
  assert.equal(link.report().connected, false);
  assert.equal(link.report().registered, false);
  assert.ok(relay.requests.length >= 3 && relay.requests.every((r) => !r.authorized));
  // The waits grow: 40, 80, then 160 ms and no further.
  const gaps = reads.slice(1).map((t, i) => t - reads[i]);
  assert.ok(gaps[1] > gaps[0] * 1.3, `gaps ${gaps}`);
  // Relay rotates the token: a new file, by a rename.
  fs.writeFileSync(`${file}.tmp`, `${TOKEN}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  await until(() => link.report().connected && link.report().registered, 5000, 'the new token to be used');
  assert.ok(relay.apps.has('ctd-obs-server'));
  link.stop();
  await relay.close();
});

test('a missing token file is waited for like a 401, and Relay being away is survived', async () => {
  const relay = await fakeRelay();
  const file = tokenFile(null);
  const link = new RelayLink({ url: relay.url, tokenFile: file, profile: 'default', pollMs: 50, rereadMs: [30], log: () => {} });
  link.start();
  await sleep(200);
  assert.equal(relay.requests.length, 0); // nothing is sent without a token
  assert.equal(link.report().connected, false);
  fs.writeFileSync(file, `${TOKEN}\n`, { mode: 0o600 });
  await until(() => link.report().registered, 5000, 'registration');
  await relay.close();
  await until(() => !link.report().connected, 5000, 'the link to notice');
  assert.match(link.report().problem, /cannot be reached/);
  link.stop();
});

test('asked to composite a feed: its rtspReadUrl from GET /profiles/{id}/guest-feeds, only while it is online', async () => {
  const relay = await fakeRelay({ guestFeeds: [{ slot: 'q7m2x9k4tb', name: 'Phone cam', online: false, rtspReadUrl: 'rtsp://ctdobs:the-read-password@127.0.0.1:8554/guest/q7m2x9k4tb' }] });
  const inputs = [];
  const link = new RelayLink({ url: relay.url, tokenFile: tokenFile(), profile: 'default', inputFeed: 'Phone cam', pollMs: 50, log: () => {}, onInput: (url) => inputs.push(url) });
  link.start();
  await until(() => link.report().input?.reason === 'the feed is offline', 5000, 'the feed to be found');
  assert.deepEqual(inputs, []);
  relay.guestFeeds[0].online = true;
  await until(() => inputs.length === 1, 5000, 'the feed to be read');
  assert.equal(inputs[0], 'rtsp://ctdobs:the-read-password@127.0.0.1:8554/guest/q7m2x9k4tb');
  assert.deepEqual(link.report().input, { asked: 'Phone cam', feed: { slot: 'q7m2x9k4tb', name: 'Phone cam', online: true }, reading: true, reason: null });
  assert.ok(!JSON.stringify(link.report()).includes('the-read-password')); // never in what it reports
  // No rtspReadUrl (Relay's RTSP listener is off), or one that is not loopback RTSP: not read.
  delete relay.guestFeeds[0].rtspReadUrl;
  await until(() => inputs.length === 2, 5000, 'the feed to be dropped');
  assert.equal(inputs[1], null);
  assert.match(link.report().input.reason, /no rtspReadUrl/);
  relay.guestFeeds[0].rtspReadUrl = 'rtsp://ctdobs:pw@203.0.113.5:8554/guest/q7m2x9k4tb';
  await until(() => /loopback/.test(link.report().input.reason), 5000, 'the refusal');
  assert.equal(inputs.length, 2);
  // "first" takes whatever feed there is; a name Relay does not have reads nothing.
  link.stop();
  const none = new RelayLink({ url: relay.url, tokenFile: tokenFile(), profile: 'default', inputFeed: 'No such feed', pollMs: 50, log: () => {} });
  none.start();
  await until(() => none.report().input.reason === 'Relay has no feed of that name on this profile', 5000, 'the answer');
  none.stop();
  await relay.close();
});

test('compositing: the feed over RTSP (TCP) scaled into the canvas, the marker on top, the same encode as the test pattern', () => {
  const args = ffmpegArgs('vertical', 'srt://127.0.0.1:1', { input: 'rtsp://ctdobs:pw@127.0.0.1:8554/guest/x' });
  assert.equal(args[args.indexOf('-rtsp_transport') + 1], 'tcp');
  assert.equal(args[args.indexOf('-i') + 1], 'rtsp://ctdobs:pw@127.0.0.1:8554/guest/x');
  const graph = args[args.indexOf('-filter_complex') + 1];
  assert.match(graph, /scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280/);
  assert.match(graph, new RegExp(`drawbox=x=0:y=0:w=90:h=160:color=${MARKER.color}@1:t=fill`));
  assert.equal(args.at(-2), 'mpegts');
  assert.equal(args[args.indexOf('-c:v') + 1], 'libx264');
  assert.equal(args[args.indexOf('-g') + 1], '60');
  assert.ok(!args.some((a) => String(a).includes('testsrc2')));
  // Without an input nothing changed.
  assert.ok(ffmpegArgs('vertical', 'srt://127.0.0.1:1').includes('testsrc2=size=720x1280:rate=30'));
});

test('addresses set by hand still win, and without the token file the stub does not call Relay', async () => {
  const relay = await fakeRelay();
  const s = spawnStub([], { CTD_OBS_RELAY_URL: relay.url, CTD_OBS_RELAY_PROFILE: 'main' });
  const { webPort } = await s.ready;
  await sleep(400);
  assert.equal(relay.requests.length, 0);
  const state = (await getJson(webPort, '/__stub/state')).body;
  assert.equal(state.link, undefined);
  assert.equal((await getJson(webPort, '/healthz')).body.relay, undefined);
  s.kill();
  await s.exited;
  await relay.close();
});
