// Record that fails without a word (docs/relay-pro/OBS.md → Record): the engine says "recording"
// while its file never grows, and takes a stop and goes on recording. Against the stand-in engine
// (tools/ctd-obs-stub, POST /__stub/record), run by Relay's own supervisor, through the routes a
// page uses: what POST /api/system/record answers, what GET /api/system/obs says, the issue, and
// that Restart video ends it. No network.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import { RECORD_TROUBLE_TEXT, type RecordResponse, type ServerObsStatus } from '../../../../shared/server-obs.js';
import type { Role } from '../../../../shared/types.js';
import { eventHubFor, type EventHub } from '../../api/event-hub.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { recordWatchOf } from '../../studio/obs-record-watch.js';
import { obsOf, type Obs } from '../../studio/obs.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';

const STUB = fileURLToPath(new URL('../../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));

describe.skipIf(process.platform === 'win32')('a recording that stands still or will not stop', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let obs: Obs;
  let hub: EventHub;
  let stubPort: number;
  let n = 0;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-record-'));
    const launcher = path.join(dir, 'ctd-obs-server');
    fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
    stubPort = await freePort();
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', '');
    vi.stubEnv('RELAY_PRO_OBS_CMD', launcher);
    vi.stubEnv('RELAY_PRO_OBS_WEB_PORT', String(stubPort));
    vi.stubEnv('RELAY_PRO_OBS_WS_PORT', String(await freePort()));
    services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    app = await buildApp(services, null);
    await app.ready();
    obs = obsOf(services)!;
    // As main() joins them: what the watch finds is one of Relay's issues.
    hub = eventHubFor(services);
    recordWatchOf(services)!.onStuck((stuck) => hub.recordHealth(stuck));
    obs.start();
    await running();
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await obs?.stop();
    hub?.close();
    await app?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  const running = () => waitFor(() => obs.status().state === 'running' && obs.status().health?.ok === true, 30_000, 'the stand-in CTD OBS to run and answer');
  function login(role: Role) {
    const user = services.repos.users.create({ username: `${role}-${n++}`, passwordHash: 'x', role });
    const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
  }
  const record = (headers: Record<string, string>, action: string) => app.inject({ method: 'POST', url: '/api/system/record', headers, payload: { action } });
  const fault = (body: unknown) => fetch(`http://127.0.0.1:${stubPort}/__stub/record`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  /** What a page reads. */
  const status = async (headers: Record<string, string>): Promise<ServerObsStatus> => (await app.inject({ method: 'GET', url: '/api/system/obs', headers })).json<ServerObsStatus>();
  const issues = () => hub.openIssues().filter((i) => i.kind === 'record.stuck');
  const seconds = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('a stop that works is a plain 200; a recording that grows, and one that is paused, are never said', async () => {
    const operator = login('operator');
    recordWatchOf(services)!.tune({ stallMs: 1200 });
    await fault({ bytes: true });
    expect((await record(operator, 'start')).statusCode).toBe(200);
    // Well past the time a recording may stand still: it grows, so nothing.
    await waitFor(() => (obs.status().health?.record?.bytes ?? 0) > 1200 * 312, 15_000, 'the recording to have grown for longer than the stall time');
    expect((await status(operator)).recordTrouble).toBeUndefined();
    // Paused: it stands still on purpose.
    expect((await record(operator, 'pause')).statusCode).toBe(200);
    const pausedAt = Date.now();
    await waitFor(() => obs.status().health?.record?.paused === true && Date.parse(obs.status().health!.at) > pausedAt + 1500, 15_000, 'a look at the paused recording after the stall time');
    expect((await status(operator)).recordTrouble).toBeUndefined();
    expect((await record(operator, 'resume')).statusCode).toBe(200);
    const stopped = await record(operator, 'stop');
    expect(stopped.statusCode).toBe(200);
    expect(stopped.json<RecordResponse>()).toMatchObject({ record: { active: false } });
    expect(stopped.json<RecordResponse>().stopping).toBeUndefined();
    expect(issues()).toEqual([]);
    await fault({ bytes: false });
  }, 60_000);

  it('a file that never grows: nothing right after the start, then "not being saved" on the status and as an issue; over when it grows again', async () => {
    const operator = login('operator');
    const watch = recordWatchOf(services)!;
    watch.tune({ stallMs: 1200, recoverMs: 100 });
    await fault({ noWrite: true });
    const started = await record(operator, 'start');
    expect(started.statusCode).toBe(200);
    expect(started.json<RecordResponse>().record).toMatchObject({ active: true, paused: false, timecode: '00:00:00.000' });
    // Just started: not judged.
    expect((await status(operator)).recordTrouble).toBeUndefined();
    await waitFor(() => obs.status().recordTrouble?.kind === 'not-writing', 15_000, 'Relay to notice the recording stands still');
    // The engine itself goes on saying it records: that is why Relay has to say it.
    const said = await status(operator);
    expect(said.health?.record).toMatchObject({ active: true, paused: false });
    expect(Object.keys(said.recordTrouble!).sort()).toEqual(['kind', 'since']);
    expect(issues()).toMatchObject([{ id: 'record.stuck', severity: 'warning', title: "The recording isn't being saved", subject: { type: 'recording' } }]);
    // Nothing of it names a file or a folder (the engine made a 0-byte file there).
    expect(JSON.stringify([said.recordTrouble, issues()])).not.toMatch(/stub-\d+|recordings|\/data|[\\/]tmp/);
    // It writes again: over, on the status and in the issues.
    await fault({ noWrite: false });
    await waitFor(() => obs.status().recordTrouble === undefined && issues().length === 0, 20_000, 'the recording to be fine again');
    expect((await record(operator, 'stop')).statusCode).toBe(200);
  }, 60_000);

  it('a stop the engine takes and does not do: 202 "still stopping", then 409 "did not stop" and an issue; Restart video ends it', async () => {
    const operator = login('operator');
    const admin = login('admin');
    const watch = recordWatchOf(services)!;
    watch.tune({ stallMs: 60_000, stopMs: 2500, recoverMs: 10_000 });
    await fault({ noStop: true });
    expect((await record(operator, 'start')).statusCode).toBe(200);
    const stop = await record(operator, 'stop');
    // Not a success: the recording still runs.
    expect(stop.statusCode).toBe(202);
    expect(stop.json<RecordResponse>()).toMatchObject({ stopping: true, record: { active: true } });
    expect((await status(operator)).recordTrouble?.kind).toBe('stopping');
    expect(issues()).toEqual([]); // still trying is not a problem yet
    await waitFor(() => obs.status().recordTrouble?.kind === 'not-stopped', 15_000, 'Relay to say the recording did not stop');
    await waitFor(() => issues().length === 1, 15_000, 'the issue');
    expect(issues()[0]).toMatchObject({ title: "The recording didn't stop", severity: 'warning' });
    // Pressed again: the engine takes it again, and the answer says what is true.
    const again = await record(operator, 'stop');
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: RECORD_TROUBLE_TEXT['not-stopped'].message, code: 'obs_record_not_stopped' });
    expect(again.json<{ error: string }>().error).toContain('Restarting video ends it');
    expect((await status(operator)).recordTrouble?.kind).toBe('not-stopped');

    // The way out: Restart video (an admin's, as it always was).
    expect((await app.inject({ method: 'POST', url: '/api/system/obs/restart', headers: operator })).statusCode).toBe(403);
    const restarted = await app.inject({ method: 'POST', url: '/api/system/obs/restart', headers: admin });
    expect(restarted.statusCode).toBe(200);
    // Gone at once, with the process it was about: no stale word while video comes back.
    expect(restarted.json<ServerObsStatus>().recordTrouble).toBeUndefined();
    expect(issues()).toEqual([]);
    await running();
    await waitFor(() => obs.status().health?.record?.active === false, 15_000, 'the new process to say it is not recording');
    const after = await status(operator);
    expect(after.recordTrouble).toBeUndefined();
    expect(issues()).toEqual([]);
    // And Record works again.
    expect((await record(operator, 'start')).statusCode).toBe(200);
    expect((await record(operator, 'stop')).statusCode).toBe(200);
    await seconds(50);
    expect((await status(operator)).recordTrouble).toBeUndefined();
  }, 90_000);
});

describe('Relay Pro', () => {
  it('has no video engine: nothing watches a recording, and Record answers 404 as before', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-record-pro-'));
    vi.stubEnv('STUDIO', 'off');
    const services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal' }));
    const app = await buildApp(services, null);
    try {
      await app.ready();
      expect(obsOf(services)).toBeNull();
      expect(recordWatchOf(services)).toBeNull();
      const user = services.repos.users.create({ username: 'admin-pro', passwordHash: 'x', role: 'admin' });
      const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
      const answer = await app.inject({ method: 'POST', url: '/api/system/record', headers: { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken }, payload: { action: 'stop' } });
      expect(answer.statusCode).toBe(404);
    } finally {
      vi.unstubAllEnvs();
      await app.close();
      await services.orchestrators.shutdown();
      closeAppDatabase(services);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
