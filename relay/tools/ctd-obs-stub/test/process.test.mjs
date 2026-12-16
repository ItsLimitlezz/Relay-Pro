// The stub as a child process, the way the supervisor (R1) runs it: ready line, slow start, crash,
// SIGTERM, a missing password file, the data directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnStub, getJson, tmpdir, sleep } from './helpers.mjs';
import { connectObs } from '../client.mjs';

test('prints a ready line with the ports and stops cleanly on SIGTERM', async () => {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, 'pw'), 'pw-for-tests');
  const s = spawnStub([], { CTD_OBS_DATA_DIR: path.join(dir, 'data'), CTD_OBS_WS_PASSWORD_FILE: path.join(dir, 'pw') });
  const { webPort, wsPort, pid } = await s.ready;
  assert.equal(pid, s.child.pid);
  assert.ok(fs.existsSync(path.join(dir, 'data')));
  assert.equal((await getJson(webPort, '/healthz')).body.ok, true);
  const obs = await connectObs(`ws://127.0.0.1:${wsPort}`, { password: 'pw-for-tests' });
  const exitedEvent = obs.nextEvent('ExitStarted');
  s.kill('SIGTERM');
  await exitedEvent;
  assert.equal((await obs.closed).code, 1001);
  assert.equal((await s.exited).code, 0);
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
  (await connectObs(`ws://127.0.0.1:${wsPort}`)).close();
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

test('an unreadable password file or bad flag exits 2; --require-supervised needs CTD_OBS_SUPERVISED=1', async () => {
  let e = await spawnStub([], { CTD_OBS_WS_PASSWORD_FILE: '/nonexistent/pw' }).exited;
  assert.equal(e.code, 2);
  e = await spawnStub(['--unhealthy', 'grumpy']).exited;
  assert.equal(e.code, 2);
  e = await spawnStub(['--require-supervised'], { CTD_OBS_SUPERVISED: '0' }).exited;
  assert.equal(e.code, 2);
});

test('the program scene survives a restart through CTD_OBS_DATA_DIR', async () => {
  const dir = tmpdir();
  let s = spawnStub([], { CTD_OBS_DATA_DIR: dir });
  let { wsPort } = await s.ready;
  const obs = await connectObs(`ws://127.0.0.1:${wsPort}`);
  await obs.request('SetCurrentProgramScene', { sceneName: 'Ending' });
  s.kill();
  await s.exited;
  s = spawnStub([], { CTD_OBS_DATA_DIR: dir });
  ({ wsPort } = await s.ready);
  const again = await connectObs(`ws://127.0.0.1:${wsPort}`);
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
