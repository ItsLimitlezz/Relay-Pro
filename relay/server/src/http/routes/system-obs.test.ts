// CTD OBS on Relay's routes (Relay Pro Max, docs/relay-pro/OBS.md): GET /api/system/obs for
// everyone signed in, PUT /api/system/obs (the Settings toggle) for admins with CSRF, audited;
// /healthz adds `obs`; GET /api/v1/status gains an additive `obs` block. With a real createObs and a
// stand-in child process (nothing run).

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import { SERVER_OBS_HELD_PREFIX, type ServerObsStatus } from '../../../../shared/server-obs.js';
import type { Orchestrator } from '../../services.js';
import type { Role } from '../../../../shared/types.js';
import { createTestApi, silentLog, type TestApi } from '../../api/test-helpers.js';
import { parseObsHealth } from '../../studio/obs-health.js';
import { bindObs, createObs, OBS_HELD_PROBLEM, OBS_SETTINGS_KEY, type Obs } from '../../studio/obs.js';
import { waitFor } from '../../studio/test-helpers.js';
import type { RouteOptions } from '../guards.js';
import healthRoutes from './health.js';

let t: TestApi;
let obs: Obs;
let dataDir: string;
let pid = 90_000;

beforeEach(async () => {
  t = await createTestApi();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-routes-'));
  obs = createObs({
    config: { dataDir, logLevel: 'info' },
    log: silentLog,
    env: {},
    settings: t.repos.settings,
    healthIntervalMs: 20,
    fetchHealth: async () => parseObsHealth({ ok: true, obs: 'running', outputs: { landscape: 'active', vertical: 'inactive' }, fps: 30, cpu: 5, skippedFrames: 1 }, '2026-12-16T00:00:00.000Z'),
    supervisor: {
      command: process.execPath,
      readyIntervalMs: 10,
      spawn: () => {
        const child = Object.assign(new EventEmitter(), { pid: pid++, stdout: new PassThrough(), stderr: new PassThrough() });
        Object.assign(child, { kill: () => (setImmediate(() => child.emit('exit', 0, null)), true) });
        return child as unknown as ChildProcess;
      },
    },
  });
  bindObs(t.services, obs);
  obs.start();
});
afterEach(async () => {
  await obs.stop();
  await t.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function login(role: Role) {
  const user = t.repos.users.create({ username: role, passwordHash: 'x', role });
  const { record, token } = t.repos.authSessions.create(user.id, { ip: null, userAgent: null });
  return { cookie: `${SESSION_COOKIE}=${token}`, csrf: record.csrfToken };
}

const put = (s: ReturnType<typeof login> | null, payload: unknown, csrf = true) =>
  t.app.inject({ method: 'PUT', url: '/api/system/obs', headers: { ...(s ? { cookie: s.cookie } : {}), ...(s && csrf ? { [CSRF_HEADER]: s.csrf } : {}) }, payload: payload as object });

describe('/api/system/obs', () => {
  it('GET needs a signed-in user and gives the status (off by default)', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/system/obs' })).statusCode).toBe(401);
    const op = login('operator');
    const res = await t.app.inject({ method: 'GET', url: '/api/system/obs', headers: { cookie: op.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ enabled: false, forced: false, setting: false, state: 'disabled', webPort: 4860, wsPort: 4455, health: null });
  });

  it('PUT is admin only, with CSRF, validated; it saves, applies and audits the toggle', async () => {
    const op = login('operator');
    expect((await put(null, { enabled: true })).statusCode).toBe(401);
    expect((await put(op, { enabled: true })).statusCode).toBe(403);
    const admin = login('admin');
    expect((await put(admin, { enabled: true }, false)).statusCode).toBe(403);
    expect((await put(admin, { enabled: 'yes' })).statusCode).toBe(400);
    expect((await put(admin, { enabled: true, extra: 1 })).statusCode).toBe(400);

    const on = await put(admin, { enabled: true });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ enabled: true, setting: true, state: 'starting' });
    expect(t.repos.settings.get(OBS_SETTINGS_KEY, null)).toEqual({ enabled: true });
    expect(t.repos.audit.list({ limit: 1 })[0]).toMatchObject({ action: 'obs.settings', detail: 'enabled=true' });
    await waitFor(() => obs.status().state === 'running', 5000, 'running');

    // The status everywhere: /healthz (ok stays Relay's own), /api/v1/status (additive block).
    const healthApp = Fastify();
    await healthApp.register(healthRoutes, { services: t.services } as RouteOptions);
    const health = (await healthApp.inject({ method: 'GET', url: '/healthz' })).json();
    await healthApp.close();
    expect(health).toMatchObject({ ok: true, obs: 'running' });
    const { secret } = t.repos.apiTokens.create({ name: 'it', scopes: ['status:read'], createdBy: null });
    const v1 = await t.app.inject({ method: 'GET', url: '/api/v1/status', headers: { authorization: `Bearer ${secret}` } });
    expect(v1.statusCode).toBe(200);
    const body = v1.json();
    expect(body.session).toBeDefined(); // what was there stays
    expect(body.obs).toEqual({
      enabled: true,
      state: 'running',
      since: expect.any(String),
      restarts: 0,
      crashes: 0,
      problem: null,
      health: { ok: true, obs: 'running', outputs: { landscape: 'active', vertical: 'inactive' }, fps: 30, cpu: 5, skippedFrames: 1, at: '2026-12-16T00:00:00.000Z' },
    });

    const off = await put(admin, { enabled: false });
    expect(off.json()).toMatchObject({ enabled: false, state: 'disabled', health: null });
    expect(t.repos.audit.list({ limit: 1 })[0]).toMatchObject({ action: 'obs.settings', detail: 'enabled=false' });
    const auditCount = t.repos.audit.list({ limit: 50 }).length;
    await put(admin, { enabled: false }); // no change: no audit line
    expect(t.repos.audit.list({ limit: 50 })).toHaveLength(auditCount);
  });
});

// Relay Pro Max R6: the web UI's wire type. What switching CTD OBS on and off means for auto
// go-live is in session-obs.test.ts (Relay's real app and go-live engines) and
// orchestrator/server-obs.test.ts: this file's app has stand-in engines.
describe('/api/system/obs (R6: the web UI\u2019s wire type)', () => {
  it('the status names the profile CTD OBS feeds and matches the web UI\u2019s shape', async () => {
    const st = obs.status();
    const wire: ServerObsStatus = st; // compile-time: the server's status stays assignable to the shared wire type
    expect(wire.profileId).toBe('default');
    // The web UI tells an admin's stop from "can't run" by how `problem` starts.
    expect(OBS_HELD_PROBLEM.startsWith(SERVER_OBS_HELD_PREFIX)).toBe(true);
  });

  it('the switch saves nothing for auto go-live and never calls a go-live engine\u2019s setAutoGoLive', async () => {
    const admin = login('admin');
    const set = vi.fn();
    const real = t.services.orchestrators.all.bind(t.services.orchestrators);
    vi.spyOn(t.services.orchestrators, 'all').mockImplementation(() => real().map((orch) => ({ ...orch, state: () => orch.state(), setAutoGoLive: set }) as unknown as Orchestrator));
    for (const enabled of [true, true, false]) expect((await put(admin, { enabled })).statusCode).toBe(200);
    expect(set).not.toHaveBeenCalled();
    expect(t.repos.settings.get('session.autoGoLive', null)).toBeNull();
    expect(t.repos.settings.get('session.autoGoLiveObs', null)).toBeNull();
  });
});
