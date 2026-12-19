// GET /api/system/logs (Relay Max, Settings › Health and logs): Relay as main() builds it, with
// the real stand-in CTD OBS (relay/tools/ctd-obs-stub) as its supervised child. Relay's own log
// and the engine's, both masked: a fake stream key and fake public addresses (RFC 5737) are
// written into both and must not come back. Not on Windows (the launcher is a shell script).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import { SYSTEM_LOGS_MAX_TAIL, type SystemLogsResponse } from '../../../../shared/server-obs.js';
import type { Role } from '../../../../shared/types.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { parseObsHealth } from '../../studio/obs-health.js';
import { obsOf, type Obs } from '../../studio/obs.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';

const STUB = fileURLToPath(new URL('../../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));
const KEY = 'live_987654321_ZyXwVuTsRqPoNmLkJiHg';
const PUBLIC = '203.0.113.9';

describe('the engine\'s new health fields', () => {
  const at = '2026-12-18T00:00:00.000Z';
  const base = { ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'off' }, fps: 30, cpu: 20, skippedFrames: 0 };

  it('are kept when the engine says them, as it says them', () => {
    const h = parseObsHealth({ ...base, renderTimeMs: 4.25, renderLagged: 12, encodeLagged: 3, memoryMb: 812, record: { active: true, paused: false, timecode: '00:12:34.567', lastFile: '2026-12-18 02-00-00.mkv' } }, at);
    expect(h).toMatchObject({ renderTimeMs: 4.25, renderLagged: 12, encodeLagged: 3, memoryMb: 812, record: { active: true, paused: false, timecode: '00:12:34.567', lastFile: '2026-12-18 02-00-00.mkv' } });
  });

  it('are absent when it does not, or says something that is not what the contract says', () => {
    const none = parseObsHealth(base, at);
    for (const key of ['renderTimeMs', 'renderLagged', 'encodeLagged', 'memoryMb', 'record']) expect(none).not.toHaveProperty(key);
    const bad = parseObsHealth({ ...base, renderTimeMs: -1, renderLagged: 'many', encodeLagged: Number.NaN, memoryMb: 1e12, record: 'yes' }, at);
    for (const key of ['renderTimeMs', 'renderLagged', 'encodeLagged', 'memoryMb', 'record']) expect(bad).not.toHaveProperty(key);
  });

  it('a recording\'s file is a name, never a path; a strange timecode is dropped', () => {
    const withPath = parseObsHealth({ ...base, record: { active: false, paused: false, timecode: '<b>', lastFile: '/data/obs/recordings/show.mkv' } }, at);
    expect(withPath.record).toEqual({ active: false, paused: false, timecode: '' });
    expect(parseObsHealth({ ...base, record: { active: true, lastFile: '..' } }, at).record).toEqual({ active: true, paused: false, timecode: '' });
    expect(parseObsHealth({ ...base, record: { paused: true } }, at)).not.toHaveProperty('record');
  });
});

describe.skipIf(process.platform === 'win32')('GET /api/system/logs', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let obs: Obs;
  let stubPort: number;
  let n = 0;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-logs-'));
    const launcher = path.join(dir, 'ctd-obs-server');
    fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
    stubPort = await freePort();
    vi.stubEnv('STUDIO', 'off');
    // 0: this server runs without video until the test switches it on (Relay Max runs it always otherwise).
    vi.stubEnv('RELAY_PRO_OBS', '0');
    vi.stubEnv('RELAY_PRO_OBS_CMD', launcher);
    vi.stubEnv('RELAY_PRO_OBS_WEB_PORT', String(stubPort));
    vi.stubEnv('RELAY_PRO_OBS_WS_PORT', String(await freePort()));
    // 'error': Relay's own start-up lines stay out of the test's output; the lines below are written as errors.
    services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'error', RELAY_EDITION: 'max' }));
    app = await buildApp(services, null);
    await app.ready();
    obs = obsOf(services)!;
    obs.start();
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await obs?.stop();
    await app?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  function login(role: Role) {
    const user = services.repos.users.create({ username: `${role}-${n++}`, passwordHash: 'x', role });
    const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
  }
  const logs = (headers: Record<string, string>, query = '') => app.inject({ method: 'GET', url: `/api/system/logs${query}`, headers });
  const stub = (p: string, body: unknown) => fetch(`http://127.0.0.1:${stubPort}/__stub/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('admins only, never cached; an operator is refused and nobody signed out gets a line', async () => {
    expect((await logs({})).statusCode).toBe(401);
    expect((await logs(login('operator'))).statusCode).toBe(403);
    const res = await logs(login('admin'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Object.keys(res.json()).sort()).toEqual(['relay', 'video', 'videoError']);
  });

  it('video off: Relay\'s own lines, masked, and why there is no video log', async () => {
    services.log.error({ peer: `${PUBLIC}:51000`, url: `rtmp://${PUBLIC}/live/${KEY}` }, `push to rtmp://${PUBLIC}:1935/live/${KEY}?key=${KEY} failed`);
    const body = (await logs(login('admin'))).json<SystemLogsResponse>();
    expect(body.video).toBeNull();
    expect(body.videoError).toBe('Video is switched off.');
    const line = body.relay.find((l) => l.includes('push to'));
    expect(line).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z ERROR push to rtmp:\/\/\[address\] failed/);
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(JSON.stringify(body)).not.toContain(PUBLIC);
  });

  it('video running: the engine\'s lines too, oldest first, masked once more on the way through', async () => {
    await obs.setEnabled(true);
    await waitFor(() => obs.status().state === 'running' && obs.status().health?.ok === true, 30_000, 'the stand-in CTD OBS to run and answer');
    // The real engine masks its own log; a line that got past it must still not get past Relay.
    await stub('log', { lines: ['02:00:00.001: first line', `02:00:00.002: [rtmp stream] Connecting to rtmp://${PUBLIC}/app/${KEY}`, `02:00:00.003: peer ${PUBLIC} key=${KEY}`, '02:00:00.004: last line'] });
    const body = (await logs(login('admin'))).json<SystemLogsResponse>();
    expect(body.videoError).toBeNull();
    expect(body.video).toEqual(['02:00:00.001: first line', '02:00:00.002: [rtmp stream] Connecting to rtmp://[address]', '02:00:00.003: peer [address] key=[redacted]', '02:00:00.004: last line']);
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(JSON.stringify(body)).not.toContain(PUBLIC);
    // tail: the last lines of each, at most; nonsense asks for the usual amount.
    const two = (await logs(login('admin'), '?tail=2')).json<SystemLogsResponse>();
    expect(two.video).toEqual(['02:00:00.003: peer [address] key=[redacted]', '02:00:00.004: last line']);
    expect(two.relay.length).toBeLessThanOrEqual(2);
    expect((await logs(login('admin'), '?tail=0')).json<SystemLogsResponse>().video).toHaveLength(4);
    expect((await logs(login('admin'), `?tail=${SYSTEM_LOGS_MAX_TAIL * 10}`)).statusCode).toBe(200);
    // The engine's status carries its new numbers once it reports them.
    await stub('health', { renderTimeMs: 6.5, renderLagged: 4, encodeLagged: 1, memoryMb: 640, record: { active: true, paused: false, timecode: '00:00:05.000' } });
    await waitFor(() => obs.status().health?.memoryMb === 640, 15_000, 'the new health numbers');
    const status = (await app.inject({ method: 'GET', url: '/api/system/obs', headers: login('operator') })).json<{ health: Record<string, unknown> }>();
    expect(status.health).toMatchObject({ renderTimeMs: 6.5, renderLagged: 4, encodeLagged: 1, memoryMb: 640, record: { active: true, paused: false, timecode: '00:00:05.000' } });
  }, 60_000);

  it('an engine that answers in a way Relay can\'t use: the reason in words, never its body', async () => {
    // A path the stand-in does not have answers 404, as an engine from before the log call would.
    const { obsCall, obsCallError } = await import('../../studio/obs-call.js');
    const admin = services.repos.users.create({ username: `admin-call-${n++}`, passwordHash: 'x', role: 'admin' });
    const session = services.repos.authSessions.create(admin.id, { ip: null, userAgent: null }).record;
    const req = { user: admin, authSession: session, ip: '127.0.0.1', protocol: 'http', host: 'relay.test' } as never;
    const missing = await obsCall(obs, req, 'GET', '/api/no-such-call');
    expect(missing.status).toBe(404);
    expect(obsCallError(missing)).toBe('not_found'); // the stand-in's own word for it: an `error` the engine sends is passed on
    expect(obsCallError({ status: 404, contentType: 'text/plain', body: 'Not found', problem: null })).toBe('Video answered 404.');
    expect(obsCallError({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Stop the show to change the frame rate.' }), problem: null })).toBe('Stop the show to change the frame rate.');
    expect(obsCallError({ status: 200, contentType: 'text/plain', body: 'x', problem: null })).toBeNull();
    // Nobody signed in on the request: nothing is signed, nothing is sent.
    expect((await obsCall(obs, { user: undefined, authSession: undefined, ip: '127.0.0.1', protocol: 'http', host: 'relay.test' } as never, 'GET', '/api/logs')).problem).toBe('Relay could not sign the request.');
    expect((await obsCall(null, req, 'GET', '/api/logs')).problem).toBe('This server has no video engine.');
  });

  it('video stopped: says so in words, and Relay\'s lines still come', async () => {
    await obs.stopNow();
    const body = (await logs(login('admin'))).json<SystemLogsResponse>();
    expect(body.video).toBeNull();
    expect(body.videoError).toBe('Video is not running.');
    expect(Array.isArray(body.relay)).toBe(true);
  });
});

describe('Relay Pro', () => {
  it('has no log view: the address is not there, and no copy of the log is kept', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-logs-pro-'));
    vi.stubEnv('STUDIO', 'off');
    const services = await createServices(loadConfig({ DATA_DIR: dir, TLS_MODE: 'off', LOG_LEVEL: 'fatal' }));
    const app = await buildApp(services, null);
    try {
      const user = services.repos.users.create({ username: 'admin-pro', passwordHash: 'x', role: 'admin' });
      const { token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
      const res = await app.inject({ method: 'GET', url: '/api/system/logs', headers: { cookie: `${SESSION_COOKIE}=${token}` } });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Not found', code: 'not_found' });
    } finally {
      vi.unstubAllEnvs();
      await app.close();
      await services.orchestrators.shutdown();
      closeAppDatabase(services);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
