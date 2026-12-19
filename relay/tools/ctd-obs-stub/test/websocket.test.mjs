// obs-websocket 5 behaviour, against the stub running in-process.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startStub, parseConfig } from '../lib/stub.mjs';
import { connectObs, authString } from '../client.mjs';
import { authString as serverAuth } from '../lib/obs.mjs';
import { supervisedEnv, getJson, sleep } from './helpers.mjs';

let PASSWORD, stub, dir, url;

before(async () => {
  const sup = supervisedEnv();
  ({ dir, password: PASSWORD } = sup);
  stub = await startStub(parseConfig(sup.env, ['--web-port', '0', '--ws-port', '0', '--quiet']), { log: () => {} });
  await stub.ready;
  url = `ws://127.0.0.1:${stub.wsPort}`;
});
after(async () => {
  await stub.stop();
});

test('auth string matches obs-websocket\'s documented algorithm', () => {
  assert.equal(authString('supersecretpassword', 'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=', '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY='),
    serverAuth('supersecretpassword', 'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=', '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY='));
  // From obs-websocket's protocol.md example.
  assert.equal(authString('supersecretpassword', 'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=', '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY='), '1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4=');
});

test('Hello carries an auth challenge; the right password identifies', async () => {
  const hello = await new Promise((resolve) => {
    const ws = new WebSocket(url, ['obswebsocket.json']);
    ws.addEventListener('message', (e) => { resolve(JSON.parse(String(e.data))); ws.close(); });
  });
  assert.equal(hello.op, 0);
  assert.equal(hello.d.rpcVersion, 1);
  assert.match(hello.d.obsWebSocketVersion, /^5\./);
  assert.ok(hello.d.authentication.challenge && hello.d.authentication.salt);
  const obs = await connectObs(url, { password: PASSWORD });
  await obs.close();
});

test('a wrong or missing password closes with 4009', async () => {
  await assert.rejects(connectObs(url, { password: 'nope' }), (e) => e.code === 4009);
  await assert.rejects(new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener('message', () => ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1 } })));
    ws.addEventListener('close', (e) => reject(Object.assign(new Error('closed'), { code: e.code })));
  }), (e) => e.code === 4009);
});

test('the password file is read again for each connection; an empty or missing file refuses, never turns authentication off', async () => {
  const file = path.join(dir, 'obs-config', 'ws-password');
  const first = await connectObs(url, { password: PASSWORD });
  try {
    // Relay wrote a new password: the next connection is held to it, the open session stays.
    fs.writeFileSync(file, 'a-new-password\n');
    await assert.rejects(connectObs(url, { password: PASSWORD }), (e) => e.code === 4009);
    const second = await connectObs(url, { password: 'a-new-password' });
    assert.equal((await first.request('GetVersion')).requestStatus.code, 100);
    await second.close();

    // Empty (a write caught half way, say): no session at all, with or without a password.
    fs.writeFileSync(file, '');
    await assert.rejects(connectObs(url, { timeoutMs: 1000 }));
    await assert.rejects(connectObs(url, { password: '', timeoutMs: 1000 }));
    await assert.rejects(connectObs(url, { password: 'a-new-password', timeoutMs: 1000 }));
    fs.writeFileSync(file, '\n');
    await assert.rejects(connectObs(url, { timeoutMs: 1000 }));

    // Gone: the same.
    fs.rmSync(file);
    await assert.rejects(connectObs(url, { timeoutMs: 1000 }));
    await assert.rejects(connectObs(url, { password: 'a-new-password', timeoutMs: 1000 }));
  } finally {
    fs.writeFileSync(file, `${PASSWORD}\n`, { mode: 0o600 });
  }
  (await connectObs(url, { password: PASSWORD })).close();
  await first.close();
});

test('a request before Identify closes with 4007; a bad rpcVersion with 4010; garbage with 4002', async () => {
  const closeAfter = (send) => new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.addEventListener('message', () => ws.send(send));
    ws.addEventListener('close', (e) => resolve(e.code));
  });
  assert.equal(await closeAfter(JSON.stringify({ op: 6, d: { requestType: 'GetVersion', requestId: 'x' } })), 4007);
  assert.equal(await closeAfter(JSON.stringify({ op: 1, d: { rpcVersion: 2 } })), 4010);
  assert.equal(await closeAfter('not json'), 4002);
});

test('an unsupported subprotocol is refused', async () => {
  // Some WebSocket clients fire only 'error' for a non-101 answer, others 'close' (1006) as well.
  const outcome = await new Promise((resolve) => {
    const ws = new WebSocket(url, ['obswebsocket.msgpack']);
    ws.addEventListener('open', () => resolve('open'));
    ws.addEventListener('error', () => resolve('refused'));
    ws.addEventListener('close', () => resolve('refused'));
  });
  assert.equal(outcome, 'refused');
});

test('GetVersion, GetSceneList, GetCurrentProgramScene', async () => {
  const obs = await connectObs(url, { password: PASSWORD });
  const v = await obs.request('GetVersion');
  assert.equal(v.requestStatus.code, 100);
  assert.equal(v.responseData.rpcVersion, 1);
  for (const r of ['GetSceneList', 'SetCurrentProgramScene', 'GetStreamStatus', 'GetRecordStatus', 'CallVendorRequest']) assert.ok(v.responseData.availableRequests.includes(r), r);
  const list = await obs.request('GetSceneList');
  assert.deepEqual(list.responseData.scenes.map((s) => s.sceneName).sort(), ['BRB', 'Ending', 'Main']);
  assert.equal(list.responseData.currentProgramSceneName, 'Main');
  const cur = await obs.request('GetCurrentProgramScene');
  assert.equal(cur.responseData.sceneName, 'Main');
  assert.equal(cur.responseData.currentProgramSceneName, 'Main');
  await obs.close();
});

test('SetCurrentProgramScene changes the scene, emits CurrentProgramSceneChanged to subscribers only, and is saved', async () => {
  const a = await connectObs(url, { password: PASSWORD });
  const b = await connectObs(url, { password: PASSWORD, eventSubscriptions: 0 });
  const r = await a.request('SetCurrentProgramScene', { sceneName: 'BRB' });
  assert.equal(r.requestStatus.result, true);
  const ev = await a.nextEvent('CurrentProgramSceneChanged');
  assert.equal(ev.eventData.sceneName, 'BRB');
  assert.equal(ev.eventIntent, 4);
  await b.request('GetVersion'); // round trip: any event would have arrived first
  assert.equal(b.events.length, 0);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'obs', 'ctd-obs-stub-state.json'), 'utf8'));
  assert.equal(saved.program, 'BRB');
  const missing = await a.request('SetCurrentProgramScene', { sceneName: 'Nope' });
  assert.equal(missing.requestStatus.code, 600);
  const noField = await a.request('SetCurrentProgramScene', {});
  assert.equal(noField.requestStatus.code, 300);
  await a.request('SetCurrentProgramScene', { sceneName: 'Main' });
  await Promise.all([a.close(), b.close()]);
});

test('stream and record: status, start/stop, state events, errors', async () => {
  const obs = await connectObs(url, { password: PASSWORD });
  assert.equal((await obs.request('GetStreamStatus')).responseData.outputActive, false);
  assert.equal((await obs.request('StopStream')).requestStatus.code, 501);
  assert.equal((await obs.request('StartStream')).requestStatus.code, 100);
  assert.equal((await obs.nextEvent('StreamStateChanged')).eventData.outputState, 'OBS_WEBSOCKET_OUTPUT_STARTING');
  assert.equal((await obs.nextEvent('StreamStateChanged')).eventData.outputState, 'OBS_WEBSOCKET_OUTPUT_STARTED');
  const st = (await obs.request('GetStreamStatus')).responseData;
  assert.equal(st.outputActive, true);
  assert.match(st.outputTimecode, /^\d\d:\d\d:\d\d\.\d{3}$/);
  assert.equal((await obs.request('StartStream')).requestStatus.code, 500);
  assert.equal((await obs.request('ToggleStream')).responseData.outputActive, false);

  assert.equal((await obs.request('GetRecordStatus')).responseData.outputActive, false);
  await obs.request('StartRecord');
  assert.equal((await obs.nextEvent('RecordStateChanged')).eventData.outputActive, true);
  assert.equal((await obs.request('GetRecordStatus')).responseData.outputActive, true);
  const stop = await obs.request('StopRecord');
  assert.match(stop.responseData.outputPath, /\.mkv$/);
  await obs.close();
});

test('CallVendorRequest: ctd-obs GetHealth, and an echo for other vendors', async () => {
  const obs = await connectObs(url, { password: PASSWORD });
  const h = await obs.request('CallVendorRequest', { vendorName: 'ctd-obs', requestType: 'GetHealth', requestData: {} });
  assert.equal(h.responseData.responseData.obs, 'running');
  const e = await obs.request('CallVendorRequest', { vendorName: 'ctd-live', requestType: 'SetLowerThird', requestData: { text: 'hi' } });
  assert.deepEqual(e.responseData, { vendorName: 'ctd-live', requestType: 'SetLowerThird', responseData: { echo: true, vendorName: 'ctd-live', requestType: 'SetLowerThird', requestData: { text: 'hi' } } });
  assert.equal((await obs.request('CallVendorRequest', { requestType: 'x' })).requestStatus.code, 300);
  const log = await getJson(stub.webPort, '/__stub/vendor-log');
  assert.ok(log.body.requests.some((r) => r.requestType === 'SetLowerThird'));
  await obs.close();
});

test('unknown requests, batches, screenshots, stats', async () => {
  const obs = await connectObs(url, { password: PASSWORD });
  assert.equal((await obs.request('NoSuchThing')).requestStatus.code, 204);
  const b = await obs.batch([{ requestType: 'GetVersion', requestId: 'a' }, { requestType: 'NoSuchThing' }, { requestType: 'GetSceneList' }], { haltOnFailure: true });
  assert.equal(b.results.length, 2);
  assert.equal(b.results[0].requestId, 'a');
  const shot = await obs.request('GetSourceScreenshot', { sourceName: 'Main', imageFormat: 'png' });
  assert.match(shot.responseData.imageData, /^data:image\/png;base64,/);
  const stats = await obs.request('GetStats');
  assert.equal(stats.responseData.activeFps, 30);
  await obs.close();
});

test('control API: scene, custom event, vendor event, and crashed health drops sessions', async () => {
  const obs = await connectObs(url, { password: PASSWORD });
  await getJson(stub.webPort, '/__stub/scene', { method: 'POST', body: JSON.stringify({ sceneName: 'Ending' }) });
  assert.equal((await obs.nextEvent('CurrentProgramSceneChanged')).eventData.sceneName, 'Ending');
  await getJson(stub.webPort, '/__stub/vendor-event', { method: 'POST', body: JSON.stringify({ vendorName: 'ctd-obs', eventType: 'Hello', eventData: { a: 1 } }) });
  assert.deepEqual((await obs.nextEvent('VendorEvent')).eventData, { vendorName: 'ctd-obs', eventType: 'Hello', eventData: { a: 1 } });
  await getJson(stub.webPort, '/__stub/event', { method: 'POST', body: JSON.stringify({ eventType: 'SceneListChanged', eventIntent: 4, eventData: { scenes: [] } }) });
  await obs.nextEvent('SceneListChanged');

  const bad = await getJson(stub.webPort, '/__stub/health', { method: 'POST', body: JSON.stringify({ unhealthy: ['crashed'] }) });
  assert.equal(bad.body.obs, 'crashed');
  const c = await obs.closed;
  assert.equal(c.code, 1006);
  assert.equal((await getJson(stub.webPort, '/healthz')).status, 503);
  await assert.rejects(connectObs(url, { password: PASSWORD, timeoutMs: 1000 }));
  const good = await getJson(stub.webPort, '/__stub/health', { method: 'POST', body: JSON.stringify({ unhealthy: [] }) });
  assert.equal(good.body.ok, true);
  (await connectObs(url, { password: PASSWORD })).close();
});

test('a client that goes away without a close frame (a plain FIN) leaves no session behind', async () => {
  const before = new Set(stub.obs.sessions);
  const socket = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: stub.wsPort, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64') } });
    req.on('error', reject);
    req.on('upgrade', (_res, s) => resolve(s));
    req.end();
  });
  socket.on('error', () => {});
  const mine = () => [...stub.obs.sessions].find((x) => !before.has(x));
  for (let i = 0; i < 50 && !mine(); i++) await sleep(10);
  const session = mine();
  assert.ok(session);
  socket.end(); // half-close: no WebSocket close frame, no reset
  for (let i = 0; i < 100 && stub.obs.sessions.has(session); i++) await sleep(10);
  assert.equal(stub.obs.sessions.has(session), false);
  socket.destroy();
});
