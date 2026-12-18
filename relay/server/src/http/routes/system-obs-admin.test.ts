// CTD OBS on Relay's routes, the parts the post-merge review added (docs/relay-pro/OBS.md):
// - POST /api/system/obs/start, /stop and /restart: admins only, with CSRF as every admin write,
//   audited; 409 while CTD OBS is switched off (they never switch it on).
// - Off means inert: with CTD OBS off, /healthz and GET /api/v1/status answer exactly as they did
//   before Relay Max (no `obs`), and Relay's real services write nothing for it under DATA_DIR.
// - Nothing an endpoint answers holds the obs-websocket password, the identity key or a file path.
// With a real createObs and a stand-in child process (nothing run).

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import type { Role } from '../../../../shared/types.js';
import { createTestApi, silentLog, type TestApi } from '../../api/test-helpers.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import { parseObsHealth } from '../../studio/obs-health.js';
import { bindObs, createObs, OBS_HELD_PROBLEM, obsOf, type Obs } from '../../studio/obs.js';
import { waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';
import type { RouteOptions } from '../guards.js';
import healthRoutes from './health.js';

let t: TestApi;
let obs: Obs;
let dataDir: string;
let pid = 95_000;
let spawns = 0;

function makeObs(env: NodeJS.ProcessEnv = {}): Obs {
  return createObs({
    config: { dataDir, logLevel: 'info' },
    log: silentLog,
    env,
    settings: t.repos.settings,
    healthIntervalMs: 20,
    fetchHealth: async () => parseObsHealth({ ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'off' }, fps: 30, cpu: 5, skippedFrames: 1 }, '2026-12-16T00:00:00.000Z'),
    supervisor: {
      command: process.execPath,
      readyIntervalMs: 10,
      spawn: () => {
        spawns++;
        const child = Object.assign(new EventEmitter(), { pid: pid++, stdout: new PassThrough(), stderr: new PassThrough() });
        Object.assign(child, { kill: () => (setImmediate(() => child.emit('exit', 0, null)), true) });
        return child as unknown as ChildProcess;
      },
    },
  });
}

beforeEach(async () => {
  t = await createTestApi();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-admin-'));
  spawns = 0;
  obs = makeObs();
  bindObs(t.services, obs);
  obs.start();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await obs.stop();
  await t.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function login(role: Role) {
  const user = t.repos.users.create({ username: `${role}-${pid++}`, passwordHash: 'x', role });
  const { record, token } = t.repos.authSessions.create(user.id, { ip: null, userAgent: null });
  return { cookie: `${SESSION_COOKIE}=${token}`, csrf: record.csrfToken };
}
type Session = ReturnType<typeof login>;

const post = (action: string, s: Session | null, csrf = true) =>
  t.app.inject({ method: 'POST', url: `/api/system/obs/${action}`, headers: { ...(s ? { cookie: s.cookie } : {}), ...(s && csrf ? { [CSRF_HEADER]: s.csrf } : {}) } });
const put = (s: Session, enabled: boolean) => t.app.inject({ method: 'PUT', url: '/api/system/obs', headers: { cookie: s.cookie, [CSRF_HEADER]: s.csrf }, payload: { enabled } });
const get = (s: Session) => t.app.inject({ method: 'GET', url: '/api/system/obs', headers: { cookie: s.cookie } });

async function healthz(): Promise<{ status: number; body: Record<string, unknown> }> {
  const app = Fastify();
  await app.register(healthRoutes, { services: t.services } as RouteOptions);
  const res = await app.inject({ method: 'GET', url: '/healthz' });
  await app.close();
  return { status: res.statusCode, body: res.json() };
}

async function v1Status(): Promise<Record<string, unknown>> {
  const { secret } = t.repos.apiTokens.create({ name: `it-${pid++}`, scopes: ['status:read'], createdBy: null });
  const res = await t.app.inject({ method: 'GET', url: '/api/v1/status', headers: { authorization: `Bearer ${secret}` } });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('POST /api/system/obs/start, /stop, /restart', () => {
  it('admins only, with CSRF; a signed-in operator reads the status and changes nothing', async () => {
    const admin = login('admin');
    const op = login('operator');
    expect((await put(admin, true)).statusCode).toBe(200);
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    const before = obs.status().pid;

    for (const action of ['start', 'stop', 'restart']) {
      expect((await post(action, null)).statusCode, `${action} signed out`).toBe(401);
      expect((await post(action, op)).statusCode, `${action} as operator`).toBe(403);
      const noCsrf = await post(action, admin, false);
      expect(noCsrf.statusCode, `${action} without CSRF`).toBe(403);
      expect(noCsrf.json()).toMatchObject({ code: 'csrf' });
      // The Settings switch is an admin write too.
      const wrongCsrf = await t.app.inject({ method: 'POST', url: `/api/system/obs/${action}`, headers: { cookie: admin.cookie, [CSRF_HEADER]: op.csrf } });
      expect(wrongCsrf.statusCode, `${action} with another session's CSRF token`).toBe(403);
    }
    expect((await t.app.inject({ method: 'PUT', url: '/api/system/obs', headers: { cookie: op.cookie, [CSRF_HEADER]: op.csrf }, payload: { enabled: false } })).statusCode).toBe(403);
    // None of that touched the child.
    expect(obs.status()).toMatchObject({ state: 'running', pid: before, setting: true });
    expect(spawns).toBe(1);
    // The operator still sees the status.
    const seen = await get(op);
    expect(seen.statusCode).toBe(200);
    expect(seen.json()).toMatchObject({ enabled: true, state: 'running', pid: before, health: { ok: true } });
    // No GET form of the actions.
    for (const action of ['start', 'stop', 'restart']) expect((await t.app.inject({ method: 'GET', url: `/api/system/obs/${action}`, headers: { cookie: admin.cookie } })).statusCode).toBe(404);
  });

  it('stop holds it stopped, start runs it again, restart gives a new process; each answers with the status and is audited', async () => {
    const admin = login('admin');
    await put(admin, true);
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    const first = obs.status().pid;

    const stopped = await post('stop', admin);
    expect(stopped.statusCode).toBe(200);
    expect(stopped.headers['cache-control']).toBe('no-store');
    expect(stopped.json()).toMatchObject({ enabled: true, setting: true, state: 'stopped', pid: null, health: null, problem: OBS_HELD_PROBLEM });
    expect(t.repos.audit.list({ limit: 1 })[0]).toMatchObject({ action: 'obs.stop', detail: 'state=stopped' });
    await new Promise((r) => setTimeout(r, 100));
    expect(spawns).toBe(1);
    expect((await healthz()).body).toMatchObject({ ok: true, obs: 'stopped' });

    const started = await post('start', admin);
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({ enabled: true, state: 'starting', problem: null });
    expect(t.repos.audit.list({ limit: 1 })[0]).toMatchObject({ action: 'obs.start', detail: 'state=starting' });
    await waitFor(() => obs.status().state === 'running', 5000, 'running again');
    expect(obs.status().pid).not.toBe(first);

    const second = obs.status().pid;
    const restarted = await post('restart', admin);
    expect(restarted.statusCode).toBe(200);
    expect(restarted.json()).toMatchObject({ enabled: true, state: 'starting' });
    expect(t.repos.audit.list({ limit: 1 })[0]).toMatchObject({ action: 'obs.restart' });
    await waitFor(() => obs.status().state === 'running', 5000, 'running a third time');
    expect(obs.status().pid).not.toBe(second);
    expect(spawns).toBe(3);
  });

  it('while CTD OBS is switched off they answer 409 and start nothing: only the switch turns it on', async () => {
    const admin = login('admin');
    for (const action of ['start', 'stop', 'restart']) {
      const res = await post(action, admin);
      expect(res.statusCode, action).toBe(409);
      expect(res.json()).toMatchObject({ code: 'obs_disabled' });
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(spawns).toBe(0);
    expect(fs.readdirSync(dataDir)).toEqual([]);
    expect(obs.status()).toMatchObject({ enabled: false, state: 'disabled', problem: null });
    expect(t.repos.audit.list({ limit: 50 }).filter((a) => a.action.startsWith('obs.'))).toEqual([]);
  });

  it('a Relay without CTD OBS: 404', async () => {
    const other = await createTestApi();
    try {
      const user = other.repos.users.create({ username: 'root', passwordHash: 'x', role: 'admin' });
      const { record, token } = other.repos.authSessions.create(user.id, { ip: null, userAgent: null });
      const headers = { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
      for (const action of ['start', 'stop', 'restart']) expect((await other.app.inject({ method: 'POST', url: `/api/system/obs/${action}`, headers })).statusCode).toBe(404);
    } finally {
      await other.close();
    }
  });
});

describe('off means inert: no changed API answer', () => {
  it('with CTD OBS off, /healthz and GET /api/v1/status have no `obs`; switched on they have it; off again it is gone', async () => {
    const admin = login('admin');
    const healthOff = await healthz();
    expect(healthOff).toEqual({ status: 200, body: { ok: true, version: '9.9.9' } });
    const statusOff = await v1Status();
    expect(statusOff).not.toHaveProperty('obs');

    await put(admin, true);
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    expect(await healthz()).toEqual({ status: 200, body: { ok: true, version: '9.9.9', obs: 'running' } });
    const statusOn = await v1Status();
    expect(statusOn.obs).toMatchObject({ enabled: true, state: 'running' });
    // Additive: everything that was there with it off is still there, unchanged in shape.
    expect(Object.keys(statusOn).filter((k) => k !== 'obs').sort()).toEqual(Object.keys(statusOff).sort());

    await put(admin, false);
    expect((await healthz()).body).toEqual(healthOff.body);
    expect(await v1Status()).not.toHaveProperty('obs');
  });

  it('/healthz is ok and 200 whatever the child does: crashed and restarting, stopped for a problem, or a status that throws', async () => {
    const admin = login('admin');
    // On, but the program is missing: stopped with a problem.
    await obs.stop();
    obs = createObs({ config: { dataDir, logLevel: 'info' }, log: silentLog, env: { RELAY_PRO_OBS: '1', RELAY_PRO_OBS_CMD: path.join(dataDir, 'missing', 'ctd-obs-server') }, settings: t.repos.settings });
    bindObs(t.services, obs);
    obs.start();
    await waitFor(() => obs.status().state === 'stopped', 2000, 'stopped');
    expect(await healthz()).toEqual({ status: 200, body: { ok: true, version: '9.9.9', obs: 'stopped' } });
    expect((await get(admin)).json()).toMatchObject({ enabled: true, forced: true, state: 'stopped', problem: expect.stringMatching(/The video engine was not found/) });

    // A status that can't be read at all is left out; Relay's own health and status are untouched.
    const broken = () => {
      throw new Error('broken');
    };
    bindObs(t.services, { ...obs, status: broken, apiStatus: broken });
    expect(await healthz()).toEqual({ status: 200, body: { ok: true, version: '9.9.9' } });
    const v1 = await v1Status();
    expect(v1.session).toBeDefined();
    expect(v1).not.toHaveProperty('obs');
  });

  it('Relay\'s real services with CTD OBS off: /healthz as before Relay Max, and nothing of CTD OBS under DATA_DIR', async () => {
    vi.stubEnv('RELAY_PRO_OBS', '0'); // the one way a Relay Max runs without video
    vi.stubEnv('RELAY_PRO_OBS_CMD', '');
    vi.stubEnv('STUDIO', 'off'); // the Studio reads Relay's environment itself; off, so nothing but Relay runs here
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-off-'));
    const services = await createServices(loadConfig({ DATA_DIR: dir, TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    const app = await buildApp(services, null);
    try {
      const real = obsOf(services)!;
      real.start(); // as main() does once Relay listens
      await new Promise((r) => setTimeout(r, 100));
      const res = await app.inject({ method: 'GET', url: '/healthz' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, version: services.config.version, studio: 'disabled' });
      expect(real.status()).toMatchObject({ enabled: false, state: 'disabled', pid: null });
      const names = fs.readdirSync(dir);
      expect(names).not.toContain('obs');
      expect(names).not.toContain('obs-config');
      expect(names.filter((n) => /^obs/i.test(n))).toEqual([]);
      expect(services.repos.settings.get('relayPro.obs', null)).toBeNull();
      await real.stop();
      expect(fs.readdirSync(dir).filter((n) => /^obs/i.test(n))).toEqual([]);
    } finally {
      await app.close();
      closeAppDatabase(services);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('what the endpoints show', () => {
  it('never the obs-websocket password, the identity key or a path under DATA_DIR', async () => {
    const admin = login('admin');
    const op = login('operator');
    const answers: string[] = [];
    answers.push((await put(admin, true)).body);
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    const password = obs.wsPassword()!;
    const key = fs.readFileSync(obs.config.identityFile, 'utf8').trim();
    expect(password).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    answers.push((await get(op)).body, (await get(admin)).body, JSON.stringify(await v1Status()), JSON.stringify(await healthz()));
    for (const action of ['restart', 'stop', 'start']) answers.push((await post(action, admin)).body);
    answers.push((await put(admin, false)).body, (await get(admin)).body);
    answers.push(JSON.stringify(t.repos.audit.list({ limit: 50 })));
    const all = answers.join('\n');
    expect(answers).toHaveLength(11);
    expect(all).toContain('"state"');
    for (const secret of [password, key, dataDir, 'ws-password', 'relay-identity.key']) expect(all).not.toContain(secret);
  });
});
