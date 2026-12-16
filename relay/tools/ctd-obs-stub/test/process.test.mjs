// The stub as a child process, the way the supervisor (R1) runs it: ready line, slow start, crash,
// SIGTERM, configuration errors (exit 78), the data directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawnStub, getJson, tmpdir, sleep } from './helpers.mjs';
import { connectObs } from '../client.mjs';

test('prints a ready line with the ports and stops cleanly on SIGTERM', async () => {
  const s = spawnStub();
  const { webPort, wsPort, pid } = await s.ready;
  assert.equal(pid, s.child.pid);
  // The data directory is made if missing, for this user only (the contract: 0700).
  assert.equal(fs.statSync(s.env.CTD_OBS_DATA_DIR).mode & 0o777, 0o700);
  assert.equal((await getJson(webPort, '/healthz')).body.ok, true);
  const obs = await connectObs(`ws://127.0.0.1:${wsPort}`, { password: s.password });
  const exitedEvent = obs.nextEvent('ExitStarted');
  s.kill('SIGTERM');
  await exitedEvent;
  assert.equal((await obs.closed).code, 1001);
  assert.deepEqual(await s.exited.then((e) => [e.code, e.signal]), [0, null]);
});

test('--start-delay: obs is "starting" (503) and the socket is closed until the delay passes', async () => {
  const s = spawnStub(['--start-delay', '800']);
  const webPort = await s.webPort;
  const h = await getJson(webPort, '/healthz');
  assert.equal(h.status, 503);
  assert.equal(h.body.obs, 'starting');
  assert.equal(h.body.ok, false);
  const { wsPort } = await s.ready;
  assert.equal((await getJson(webPort, '/healthz')).body.obs, 'running');
  (await connectObs(`ws://127.0.0.1:${wsPort}`, { password: s.password })).close();
  s.kill();
  await s.exited;
});

test('--crash-after exits with --crash-code', async () => {
  const s = spawnStub(['--crash-after', '200', '--crash-code', '3']);
  await s.ready;
  const e = await s.exited;
  assert.equal(e.code, 3);
});

test('POST /__stub/crash exits with the code asked for', async () => {
  const s = spawnStub([]);
  const { webPort } = await s.ready;
  const r = await getJson(webPort, '/__stub/crash', { method: 'POST', body: '{"code":7}' });
  assert.equal(r.status, 202);
  assert.equal((await s.exited).code, 7);
});

test('--ignore-sigterm keeps running until SIGKILL', async () => {
  const s = spawnStub(['--ignore-sigterm']);
  const { webPort } = await s.ready;
  s.kill('SIGTERM');
  await sleep(300);
  assert.equal(s.child.exitCode, null);
  assert.equal((await getJson(webPort, '/healthz')).status, 200);
  s.kill('SIGKILL');
  assert.equal((await s.exited).signal, 'SIGKILL');
});

test('a configuration error exits 78 (the supervisor does not restart on it)', async () => {
  const code = async (args, env) => (await spawnStub(args, env).exited).code;
  const tmp = tmpdir();
  // A bad flag or value.
  assert.equal(await code(['--unhealthy', 'grumpy']), 78);
  assert.equal(await code(['--bogus']), 78);
  assert.equal(await code(['--web-port', 'eighty']), 78);
  assert.equal(await code(['--web-port', '70000']), 78);
  assert.equal(await code(['--require-supervised'], { CTD_OBS_SUPERVISED: '0' }), 78);
  // Supervised: the contract's files and directory must be there and usable.
  assert.equal(await code([], { CTD_OBS_WS_PASSWORD_FILE: '/nonexistent/pw' }), 78);
  assert.equal(await code([], { CTD_OBS_WS_PASSWORD_FILE: undefined }), 78);
  fs.writeFileSync(path.join(tmp, 'empty-pw'), '\n');
  assert.equal(await code([], { CTD_OBS_WS_PASSWORD_FILE: path.join(tmp, 'empty-pw') }), 78);
  assert.equal(await code([], { CTD_OBS_IDENTITY_FILE: undefined }), 78);
  assert.equal(await code([], { CTD_OBS_IDENTITY_FILE: '/nonexistent/key' }), 78);
  assert.equal(await code([], { CTD_OBS_DATA_DIR: undefined }), 78);
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, 'key'), 'not hex\n');
  // A data directory that can't be made (its parent is a file).
  assert.equal(await code([], { CTD_OBS_DATA_DIR: path.join(dir, 'key', 'obs') }), 78);
  const bad = await spawnStub([], { CTD_OBS_IDENTITY_FILE: path.join(dir, 'key') }).exited;
  assert.equal(bad.code, 78);
  assert.match(bad.stderr, /CTD_OBS_IDENTITY_FILE/);
});

test('by hand (CTD_OBS_SUPERVISED not 1) it starts without the files, with warnings', async () => {
  const s = spawnStub([], { CTD_OBS_SUPERVISED: undefined, CTD_OBS_DATA_DIR: undefined, CTD_OBS_WS_PASSWORD_FILE: undefined, CTD_OBS_IDENTITY_FILE: undefined });
  const { webPort, wsPort } = await s.ready;
  assert.ok(s.lines.some((l) => /warning: CTD_OBS_SUPERVISED is not 1/.test(l)));
  assert.ok(s.lines.some((l) => /warning: CTD_OBS_WS_PASSWORD_FILE is not set/.test(l)));
  (await connectObs(`ws://127.0.0.1:${wsPort}`)).close();
  // No identity secret: the page lets nobody in.
  assert.equal((await getJson(webPort, '/', { headers: { 'x-forwarded-for': '192.0.2.10' } })).status, 401);
  s.kill();
  await s.exited;
});

test('the listeners are loopback only: CTD_OBS_BIND can never put them on the network', async () => {
  for (const bind of ['0.0.0.0', '::', '192.0.2.5', 'overlay.example.com']) {
    const e = await spawnStub([], { CTD_OBS_BIND: bind }).exited;
    assert.equal(e.code, 78, bind);
    assert.match(e.stderr, /loopback/);
  }
  const s = spawnStub([], { CTD_OBS_BIND: '127.0.0.1' });
  const { webPort, wsPort } = await s.ready;
  // Both ports answer on loopback, and are bound to it alone.
  for (const port of [webPort, wsPort]) {
    const state = (await getJson(webPort, '/__stub/state')).body;
    assert.deepEqual(state.listening, { host: '127.0.0.1', webPort, wsPort });
    await new Promise((resolve, reject) => net.connect(port, '127.0.0.1').once('connect', function () { this.destroy(); resolve(); }).once('error', reject));
  }
  s.kill();
  await s.exited;
});

test('a port that is taken is exit 1, not a configuration error: a restart may fix it', async () => {
  const taken = net.createServer();
  await new Promise((r) => taken.listen(0, '127.0.0.1', r));
  const port = String(taken.address().port);
  assert.equal((await spawnStub(['--web-port', port]).exited).code, 1);
  assert.equal((await spawnStub(['--ws-port', port]).exited).code, 1);
  await new Promise((r) => taken.close(r));
});

test('records what Relay gave it (the contract\'s variables, the Relay link) without ever reading or showing a secret', async () => {
  const dir = tmpdir();
  const tokenFile = path.join(dir, 'relay-internal.token');
  fs.writeFileSync(tokenFile, 'token-value-that-must-not-appear\n', { mode: 0o600 });
  const s = spawnStub([], { CTD_OBS_RELAY_URL: 'http://127.0.0.1:18080/api/v1', CTD_OBS_RELAY_TOKEN_FILE: tokenFile, CTD_OBS_RELAY_PROFILE: 'main', RELAY_SECRET_FOR_TESTS: 'value-that-must-not-appear' });
  const { webPort } = await s.ready;
  const res = await fetch(`http://127.0.0.1:${webPort}/__stub/state`);
  const text = await res.text();
  const state = JSON.parse(text);
  assert.deepEqual(state.contract, { supervised: true, dataDir: s.env.CTD_OBS_DATA_DIR, basePath: '/obs', passwordFile: s.env.CTD_OBS_WS_PASSWORD_FILE, identityFile: s.env.CTD_OBS_IDENTITY_FILE });
  assert.deepEqual(state.relay, { url: 'http://127.0.0.1:18080/api/v1', tokenFile, token: 'readable', profile: 'main' });
  // The names of the child's whole environment, so a supervisor test can check its allow-list.
  assert.deepEqual(state.envNames, Object.keys(s.env).sort());
  assert.ok(state.envNames.includes('RELAY_SECRET_FOR_TESTS'));
  for (const secret of ['token-value-that-must-not-appear', 'value-that-must-not-appear', s.password, s.secret.toString('hex')]) {
    assert.ok(!text.includes(secret));
    assert.ok(!s.lines.join('\n').includes(secret));
  }
  s.kill();
  await s.exited;

  const none = spawnStub([], { CTD_OBS_RELAY_TOKEN_FILE: path.join(dir, 'missing.token') });
  const ports = await none.ready;
  const relay = (await getJson(ports.webPort, '/__stub/state')).body.relay;
  assert.deepEqual(relay, { url: '', tokenFile: path.join(dir, 'missing.token'), token: 'unreadable', profile: '' });
  none.kill();
  await none.exited;
});

test('the program scene survives a restart through CTD_OBS_DATA_DIR', async () => {
  const dir = path.join(tmpdir(), 'obs');
  let s = spawnStub([], { CTD_OBS_DATA_DIR: dir });
  let { wsPort } = await s.ready;
  const obs = await connectObs(`ws://127.0.0.1:${wsPort}`, { password: s.password });
  await obs.request('SetCurrentProgramScene', { sceneName: 'Ending' });
  s.kill();
  await s.exited;
  s = spawnStub([], { CTD_OBS_DATA_DIR: dir });
  ({ wsPort } = await s.ready);
  const again = await connectObs(`ws://127.0.0.1:${wsPort}`, { password: s.password });
  assert.equal((await again.request('GetCurrentProgramScene')).responseData.sceneName, 'Ending');
  again.close();
  s.kill();
  await s.exited;
});

test('the web port can refuse connections for a while (--listen-delay)', async () => {
  const s = spawnStub(['--listen-delay', '500']);
  const t0 = Date.now();
  await s.ready;
  assert.ok(Date.now() - t0 >= 450);
  s.kill();
  await s.exited;
});
