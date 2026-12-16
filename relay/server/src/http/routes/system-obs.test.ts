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
import type { ServerObsStatus } from '../../../../shared/server-obs.js';
import type { Orchestrator } from '../../services.js';
import type { Role } from '../../../../shared/types.js';
import { createTestApi, silentLog, type TestApi } from '../../api/test-helpers.js';
import { parseObsHealth } from '../../studio/obs-health.js';
import { bindObs, createObs, OBS_SETTINGS_KEY, type Obs } from '../../studio/obs.js';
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

// Relay Pro Max R6: the web UI's restart and the auto go-live default.
describe('/api/system/obs (R6: restart, auto go-live default)', () => {
  const restart = (s: ReturnType<typeof login> | null, csrf = true) =>
    t.app.inject({ method: 'POST', url: '/api/system/obs/restart', headers: { ...(s ? { cookie: s.cookie } : {}), ...(s && csrf ? { [CSRF_HEADER]: s.csrf } : {}) } });

  /** The default profile's orchestrator with a working auto go-live switch (the test registry has none). */
  function autoGoLive(initial: boolean) {
    let value = initial;
    const set = vi.fn((v: boolean) => {
      value = v;
    });
    const real = t.services.orchestrators.get.bind(t.services.orchestrators);
    vi.spyOn(t.services.orchestrators, 'get').mockImplementation((id: string) => {
      const orch = real(id);
      return { ...orch, state: () => ({ ...orch.state(), autoGoLive: value }), setAutoGoLive: set } as unknown as Orchestrator;
    });
    return { set, value: () => value };
  }

  it('the status names the profile CTD OBS feeds and matches the web UI’s shape', async () => {
    const st = obs.status();
    const wire: ServerObsStatus = st; // compile-time: the server's status stays assignable to the shared wire type
    expect(wire.profileId).toBe('default');
  });

  it('POST restart: admin only with CSRF; 409 while off; restarts, counts and audits while on', async () => {
    const op = login('operator');
    expect((await restart(null)).statusCode).toBe(401);
    expect((await restart(op)).statusCode).toBe(403);
    const admin = login('admin');
    expect((await restart(admin, false)).statusCode).toBe(403);
    const off = await restart(admin);
    expect(off.statusCode).toBe(409);
    expect(off.json()).toMatchObject({ code: 'obs_disabled' });

    autoGoLive(false);
    await put(admin, { enabled: true });
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    const firstPid = obs.status().pid;
    const res = await restart(admin);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ enabled: true, restarts: 1 });
    await waitFor(() => obs.status().state === 'running', 5000, 'running again');
    expect(obs.status().pid).not.toBe(firstPid);
    expect(t.repos.audit.list({ limit: 1 })[0]).toMatchObject({ action: 'obs.restart' });
  });

  it('turning it on turns auto go-live off for the profile it feeds (audited); turning it off leaves it', async () => {
    const admin = login('admin');
    const auto = autoGoLive(true);
    await put(admin, { enabled: true });
    expect(auto.set).toHaveBeenCalledWith(false);
    expect(auto.value()).toBe(false);
    expect(t.repos.audit.list({ limit: 5 }).map((a) => a.action)).toContain('session.auto');

    // The operator turns it back on deliberately: saving the switch again (already on) doesn't undo that.
    auto.set.mockClear();
    auto.set(true);
    auto.set.mockClear();
    await put(admin, { enabled: true });
    await put(admin, { enabled: false });
    expect(auto.set).not.toHaveBeenCalled();
    expect(auto.value()).toBe(true);
  });

  it('auto go-live already off: nothing changed, nothing audited for it', async () => {
    const admin = login('admin');
    const auto = autoGoLive(false);
    await put(admin, { enabled: true });
    expect(auto.set).not.toHaveBeenCalled();
    expect(t.repos.audit.list({ limit: 5 }).map((a) => a.action)).not.toContain('session.auto');
  });
});
