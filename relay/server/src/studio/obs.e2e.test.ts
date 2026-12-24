// End to end: Relay's app (buildApp) with the REAL stand-in CTD OBS (relay/tools/ctd-obs-stub) as
// its supervised third child, started the way the image starts CTD OBS: RELAY_PRO_OBS_CMD names a
// launcher with no arguments, here a two-line script in the test's temp directory that runs
// ctd-obs-stub.mjs with this Node. A stand-in Studio (fixtures/fake-overlay.mjs) runs beside it,
// to show what the OBS child does never touches it.
//
// Proved here, in order: with the feature off nothing starts, nothing is written, no answer
// changes; switched on it reaches running with what the contract promises (environment, files,
// loopback, the password and the key the child really uses); Relay's status shows the child's
// health report, the unhealthy (503) one too, and survives a child that stops answering; a crash is
// followed by restarting, then running, with Relay and the Studio untouched; a flood of output
// neither fills Relay's log nor holds Relay up; stop ends it within the timeout, a child that
// ignores SIGTERM is killed at the timeout; exit code 78 is not restarted; no secret is in Relay's
// log. Takes about 15 s.

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../shared/api.js';
import { silentLog } from '../api/test-helpers.js';
import type { AppConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { buildApp } from '../http/app.js';
import { createOrchestratorRegistry } from '../orchestrator/registry.js';
import { createPlatformRegistry } from '../platforms/registry.js';
import { createSecretBox } from '../security/secretbox.js';
import type { AppServices, Repos } from '../services.js';
import { bindStudio, createStudio, type Studio } from './index.js';
import { bindObs, createObs, OBS_CONFIG_PROBLEM, OBS_FIXED_ENV, OBS_HELD_PROBLEM, OBS_NICENESS, OBS_STOP_TIMEOUT_MS, type Obs, type ObsRelayLinkEnv, type ObsStatus } from './obs.js';
import { freePort, waitFor } from './test-helpers.js';

const STUB_DIR = fileURLToPath(new URL('../../../tools/ctd-obs-stub/', import.meta.url));
const STUB = path.join(STUB_DIR, 'ctd-obs-stub.mjs');
const FAKE_OVERLAY = fileURLToPath(new URL('./fixtures/fake-overlay.mjs', import.meta.url));

// Relay's own secrets, as they are set on a container: none of them may reach the child or the log.
const SECRETS: Record<string, string> = {
  TUNNEL_TOKEN: 'e2e-tunnel-token-4f1c9a',
  MASTER_KEY: 'e2e-master-key-7b2d10',
  RELAY_SECRET: 'e2e-relay-secret-93ac55',
  KICK_PUSHER_KEY: 'e2e-platform-key-1d6e08',
  SKP_MASTER_KEY: 'e2e-overlay-master-key-c0ffee',
  SKP_GITHUB_TOKEN: 'e2e-overlay-github-token-5a5a5a',
};

interface StubState {
  health: { ok: boolean; obs: string };
  contract: { supervised: boolean; dataDir: string; basePath: string; passwordFile: string; identityFile: string };
  relay: { url: string; tokenFile: string; token: string; profile: string };
  envNames: string[];
  listening: { host: string; webPort: number; wsPort: number };
  sessions: number;
}

interface ObsClient {
  request(type: string, data?: unknown): Promise<{ requestStatus: { result: boolean }; responseData?: Record<string, unknown> }>;
  close(): void;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** True when something accepts connections on this loopback port. */
const listening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });

/** How late this process's own timers run, at worst, while it is measured: Relay's event loop being held up shows here. */
function lagMeter() {
  let worst = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const t = performance.now();
    worst = Math.max(worst, t - last - 10);
    last = t;
  }, 10);
  return {
    stop(): number {
      clearInterval(timer);
      return worst;
    },
  };
}

describe.skipIf(process.platform === 'win32')('CTD OBS end to end: Relay with the real stand-in as its supervised child', () => {
  let tmp: string;
  let dataDir: string;
  let launcher: string;
  let app: FastifyInstance;
  let url: string;
  let repos: Repos;
  let studio: Studio;
  let obs: Obs;
  let webPort: number;
  let wsPort: number;
  let admin: { cookie: string; csrf: string };
  let operator: { cookie: string; csrf: string };
  const logLines: Record<string, unknown>[] = [];
  const others: Obs[] = [];

  const signIn = (username: string, role: 'admin' | 'operator') => {
    const user = repos.users.create({ username, passwordHash: 'x', role });
    const { record, token } = repos.authSessions.create(user.id, { ip: null, userAgent: null });
    return { cookie: `${SESSION_COOKIE}=${token}`, csrf: record.csrfToken };
  };
  const api = async (method: string, p: string, who: { cookie: string; csrf: string } | null = admin, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
    const res = await fetch(`${url}${p}`, {
      method,
      headers: { ...(who ? { cookie: who.cookie, [CSRF_HEADER]: who.csrf } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const status = async (): Promise<ObsStatus> => (await api('GET', '/api/system/obs', operator)).body as unknown as ObsStatus;
  const healthz = async (): Promise<{ status: number; body: Record<string, unknown>; ms: number }> => {
    const t0 = performance.now();
    const res = await fetch(`${url}/healthz`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, ms: performance.now() - t0 };
  };
  /** The stand-in's own control API, straight to its port (never through Relay). */
  const stub = async <T = StubState>(p: string, body?: unknown, port = webPort): Promise<T> => {
    const res = await fetch(`http://127.0.0.1:${port}/__stub/${p}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return (await res.json()) as T;
  };
  const logSink = () =>
    new Writable({
      write(chunk, _enc, done) {
        for (const line of String(chunk).split('\n').filter(Boolean)) logLines.push(JSON.parse(line) as Record<string, unknown>);
        done();
      },
    });
  /** A launcher as the image has one at /opt/ctd-obs/bin/ctd-obs-server: a program with no arguments. */
  const writeLauncher = (name: string, script: string): string => {
    const file = path.join(tmp, 'bin', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    return file;
  };
  /** Another CTD OBS service of its own (data directory, ports, launcher), for the cases that need a different child. */
  const another = async (name: string, opts: { cmd?: string; env?: NodeJS.ProcessEnv; stopTimeoutMs?: number } = {}) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    const ports = { web: await freePort(), ws: await freePort() };
    const o = createObs({
      config: { dataDir: dir, logLevel: 'info' },
      log: pino({ level: 'debug' }, logSink()).child({ mod: 'obs', case: name }),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, RELAY_PRO_OBS: '1', RELAY_PRO_OBS_CMD: opts.cmd ?? launcher, RELAY_PRO_OBS_WEB_PORT: String(ports.web), RELAY_PRO_OBS_WS_PORT: String(ports.ws), ...opts.env },
      healthIntervalMs: 100,
      supervisor: { readyIntervalMs: 50, backoff: { initialMs: 200, maxMs: 1000, resetAfterMs: 60_000 }, ...(opts.stopTimeoutMs ? { stopTimeoutMs: opts.stopTimeoutMs } : {}) },
    });
    others.push(o);
    return { obs: o, dir, ports, lines: () => logLines.filter((l) => l.case === name) };
  };

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-e2e-'));
    dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir);
    launcher = writeLauncher('ctd-obs-server', STUB);
    webPort = await freePort();
    wsPort = await freePort();

    const secretBox = createSecretBox(crypto.randomBytes(32));
    repos = createRepos(openDatabase(':memory:'), secretBox);

    // The Studio, with a stand-in Overlay: a second child that must never notice the third.
    const overlayDir = path.join(tmp, 'overlay');
    fs.mkdirSync(path.join(overlayDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(overlayDir, 'src', 'main.js'), '');
    studio = createStudio({
      config: { dataDir, ffmpegBin: 'ffmpeg', logLevel: 'info' },
      log: pino({ level: 'silent' }),
      env: { PATH: process.env.PATH, OVERLAY_DIR: overlayDir, OVERLAY_PORT: String(await freePort()) },
      supervisor: { args: [FAKE_OVERLAY], readyIntervalMs: 50 },
    });

    obs = createObs({
      config: { dataDir, logLevel: 'info' },
      log: pino({ level: 'debug' }, logSink()).child({ mod: 'obs' }),
      // Relay's environment on a container: its own settings and secrets, the Studio's, and CTD_OBS_* for the child.
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TZ: 'UTC',
        DATA_DIR: dataDir,
        RELAY_PRO_OBS_CMD: launcher,
        RELAY_PRO_OBS_WEB_PORT: String(webPort),
        RELAY_PRO_OBS_WS_PORT: String(wsPort),
        ...SECRETS,
        CTD_OBS_STUB_SCENES: 'Main,BRB',
        CTD_OBS_WEB_PORT: '1', // the operator's value never replaces what Relay sets itself
        CTD_OBS_IDENTITY_FILE: '/dev/null',
      },
      settings: repos.settings,
      users: () => repos.users.list(),
      healthIntervalMs: 100,
      // The real 30 s to stop is left as it is.
      supervisor: { readyIntervalMs: 50, backoff: { initialMs: 200, maxMs: 1000, resetAfterMs: 60_000 } },
    });
    // The typed way in for the part that issues the built-in token (R3/R4): shown by the stand-in below.
    obs.addChildEnv((): ObsRelayLinkEnv => ({ CTD_OBS_RELAY_URL: 'http://127.0.0.1:41234/api/v1', CTD_OBS_RELAY_TOKEN_FILE: path.join(dataDir, 'obs-config', 'relay-internal.token'), CTD_OBS_RELAY_PROFILE: 'main' }));

    const config = { tlsMode: 'off', version: '1.2.3', webPort: 8443, httpPort: 8080, trustProxy: false, rtmpPort: 1935, dataDir } as AppConfig;
    const services = {
      config,
      log: silentLog,
      bus: new EventBus(),
      repos,
      secretBox,
      tls: { mode: 'off', status: () => ({ fingerprint256: null }) },
      chat: { recent: () => [], overlayToken: vi.fn(async () => 'T'.repeat(43)), rotateOverlayToken: vi.fn(), profileForOverlayToken: vi.fn(async () => null), attach: vi.fn() },
      platforms: createPlatformRegistry(),
      media: { feeds: () => [], ingestKeys: async () => ({}), appName: 'live' },
      apps: { list: () => [], get: () => null },
      pairings: { list: () => [] },
      browser: {},
      pushes: {},
      appSettings: () => ({ publicBaseUrl: '', ingestHost: '', disconnectGraceSec: 15 }),
      publicBaseUrl: () => 'http://localhost:8443',
    } as unknown as AppServices;
    services.orchestrators = createOrchestratorRegistry(services);
    bindStudio(services, studio);
    bindObs(services, obs);
    app = await buildApp(services, null);
    await app.listen({ host: '127.0.0.1', port: 0 });
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    admin = signIn('ann', 'admin');
    operator = signIn('ole', 'operator');

    // As main() does once Relay listens.
    studio.start();
    obs.start();
    await waitFor(() => studio.status().state === 'running', 20_000, 'the Studio stand-in to run');
  }, 60_000);

  afterAll(async () => {
    await Promise.all([obs, ...others].map((o) => o?.stop()));
    await studio?.stop();
    await app?.close();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }, 90_000);

  it('with the feature off nothing starts, nothing is written, nothing listens, and no answer changed', async () => {
    await new Promise((r) => setTimeout(r, 300));
    expect(await status()).toMatchObject({ enabled: false, forced: false, setting: false, state: 'disabled', pid: null, problem: null, health: null, lastExit: null, restarts: 0 });
    // Under DATA_DIR: the Studio's two directories, and nothing of CTD OBS.
    expect(fs.readdirSync(dataDir).sort()).toEqual(['overlay', 'overlay-config']);
    expect(await listening(webPort)).toBe(false);
    expect(await listening(wsPort)).toBe(false);
    // /healthz is what it was before Relay Max.
    expect((await healthz()).body).toEqual({ ok: true, version: '1.2.3', studio: 'running' });
    // Start, stop and restart are not the switch: they change nothing while it is off.
    for (const action of ['start', 'restart', 'stop']) expect(await api('POST', `/api/system/obs/${action}`)).toMatchObject({ status: 409, body: { code: 'obs_disabled' } });
    await new Promise((r) => setTimeout(r, 200));
    expect(fs.readdirSync(dataDir).sort()).toEqual(['overlay', 'overlay-config']);
    expect(repos.settings.get('relayPro.obs', null)).toBeNull();
    expect(logLines.filter((l) => /starting|is running/.test(String(l.msg)))).toEqual([]);
  });

  it('switching it on is an admin\'s: not a signed-out visitor, not an operator, not without CSRF', async () => {
    expect((await api('PUT', '/api/system/obs', null, { enabled: true })).status).toBe(401);
    expect((await api('PUT', '/api/system/obs', operator, { enabled: true })).status).toBe(403);
    const noCsrf = await fetch(`${url}/api/system/obs`, { method: 'PUT', headers: { cookie: admin.cookie, 'content-type': 'application/json' }, body: '{"enabled":true}' });
    expect(noCsrf.status).toBe(403);
    expect((await api('GET', '/api/system/obs', null)).status).toBe(401);
    expect(await status()).toMatchObject({ enabled: false, state: 'disabled' });
    expect(fs.readdirSync(dataDir).sort()).toEqual(['overlay', 'overlay-config']);
  });

  it('switched on, it reaches running, with the contract\'s environment and files, on loopback only', async () => {
    const on = await api('PUT', '/api/system/obs', admin, { enabled: true });
    expect(on).toMatchObject({ status: 200, body: { enabled: true, setting: true, forced: false, state: 'starting' } });
    expect(repos.settings.get('relayPro.obs', null)).toEqual({ enabled: true });
    await waitFor(() => obs.status().state === 'running', 20_000, 'CTD OBS to run');

    const s = await status();
    expect(s).toMatchObject({ enabled: true, state: 'running', webPort, wsPort, restarts: 0, problem: null, lastExit: null });
    expect(alive(s.pid!)).toBe(true);
    expect((await healthz()).body).toEqual({ ok: true, version: '1.2.3', studio: 'running', obs: 'running' });
    // While the processor is full, Relay goes before it; the Studio runs at Relay's own priority.
    expect(os.getPriority(s.pid!)).toBe(Math.min(19, os.getPriority() + OBS_NICENESS));
    expect(os.getPriority(studio.status().pid!)).toBe(os.getPriority());

    // What the child was really given (the stand-in reports names and paths, never a value).
    const state = await stub('state');
    expect(state.contract).toEqual({
      supervised: true,
      dataDir: path.join(dataDir, 'obs'),
      basePath: '/obs',
      passwordFile: path.join(dataDir, 'obs-config', 'ws-password'),
      identityFile: path.join(dataDir, 'obs-config', 'relay-identity.key'),
    });
    expect(state.listening).toEqual({ host: '127.0.0.1', webPort, wsPort });
    expect(state.relay).toEqual({ url: 'http://127.0.0.1:41234/api/v1', tokenFile: path.join(dataDir, 'obs-config', 'relay-internal.token'), token: 'unreadable', profile: 'main' });
    // The allow-list, as the child's own process sees it: no secret of Relay's, nothing of the Studio's.
    for (const name of Object.keys(SECRETS)) expect(state.envNames, name).not.toContain(name);
    expect(state.envNames.filter((n) => /^(RELAY_|SKP_|DATA_DIR$)/.test(n))).toEqual([]);
    // (PWD, OLDPWD, SHLVL and _ are the launcher's shell's own, not from Relay.)
    const fromRelay = state.envNames.filter((n) => !['PWD', 'OLDPWD', 'SHLVL', '_'].includes(n));
    expect(fromRelay).toEqual(['CTD_OBS_LOG_LEVEL', 'CTD_OBS_RELAY_PROFILE', 'CTD_OBS_RELAY_TOKEN_FILE', 'CTD_OBS_RELAY_URL', 'CTD_OBS_STUB_SCENES', 'HOME', 'PATH', 'TZ', ...OBS_FIXED_ENV].sort());
    // Its command line holds the launcher's two paths and nothing else.
    if (process.platform === 'linux') expect(fs.readFileSync(`/proc/${s.pid}/cmdline`, 'utf8').split('\0').filter(Boolean)).toEqual([process.execPath, STUB]);

    // Under DATA_DIR: obs/ is the child's own, obs-config/ is Relay's for it.
    expect(fs.readdirSync(dataDir).sort()).toEqual(['obs', 'obs-config', 'overlay', 'overlay-config']);
    expect(fs.readdirSync(path.join(dataDir, 'obs-config')).sort()).toEqual(['relay-identity.key', 'ws-password']);
    const mode = (p: string) => fs.statSync(path.join(dataDir, p)).mode & 0o777;
    expect([mode('obs'), mode('obs-config'), mode('obs-config/ws-password'), mode('obs-config/relay-identity.key')]).toEqual([0o700, 0o700, 0o600, 0o600]);
    // Relay itself writes nothing into the child's own directory.
    expect(fs.readdirSync(path.join(dataDir, 'obs')).filter((n) => !n.startsWith('ctd-obs-stub'))).toEqual([]);
  });

  it('the password in the file is the one obs-websocket asks for, and the key is the one the child checks identities with', async () => {
    const { connectObs } = (await import(pathToFileURL(path.join(STUB_DIR, 'client.mjs')).href)) as { connectObs(url: string, opts: { password?: string; timeoutMs?: number }): Promise<ObsClient> };
    const password = obs.wsPassword()!;
    expect(password).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const client = await connectObs(`ws://127.0.0.1:${wsPort}`, { password });
    const scenes = await client.request('GetSceneList');
    expect(scenes.requestStatus.result).toBe(true);
    expect((scenes.responseData!.scenes as { sceneName: string }[]).map((x) => x.sceneName).sort()).toEqual(['BRB', 'Main']); // CTD_OBS_STUB_SCENES was passed on
    client.close();
    await expect(connectObs(`ws://127.0.0.1:${wsPort}`, { password: 'not-the-password' })).rejects.toMatchObject({ code: 4009 });
    await expect(connectObs(`ws://127.0.0.1:${wsPort}`, {})).rejects.toMatchObject({ code: 4009 });

    // The identity header Relay signs for the /obs/ proxy (R2) verifies in the child, as it will receive it.
    const user = repos.users.list().find((u) => u.username === 'ann')!;
    const req = { user, authSession: { id: 'session-1' }, method: 'GET' } as unknown as Parameters<Obs['identity']['headersFor']>[0];
    const whoami = await fetch(`http://127.0.0.1:${webPort}/whoami`, { headers: { ...obs.identity.headersFor(req, '/whoami'), 'x-forwarded-for': '192.0.2.10', 'x-forwarded-prefix': '/obs' } });
    expect(whoami.status).toBe(200);
    expect(await whoami.json()).toMatchObject({ path: '/whoami', basePath: '/obs', identity: { verified: true, claims: { name: 'ann', role: 'admin', owner: true, m: 'GET', p: '/whoami' } } });
    // The Studio's key is another secret: a header signed with it is refused.
    const studioHeader = studio.identity.headersFor(req, '/whoami');
    expect(Object.keys(studioHeader)).toEqual(['x-relaypro-identity']);
    const refused = await fetch(`http://127.0.0.1:${webPort}/whoami`, { headers: { ...studioHeader, 'x-forwarded-for': '192.0.2.10' } });
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchObject({ code: 'identity_invalid', reason: 'signature' });
    expect(fs.readFileSync(path.join(dataDir, 'obs-config', 'relay-identity.key'), 'utf8')).not.toBe(fs.readFileSync(path.join(dataDir, 'overlay-config', 'relay-identity.key'), 'utf8'));
  });

  it('Relay\'s status shows the child\'s health report: ok, then unhealthy (its 503), then nothing while it does not answer', async () => {
    await waitFor(() => obs.status().health?.ok === true, 5000, 'the ok report');
    const ok = await status();
    expect(ok.health).toEqual({ ok: true, obs: 'running', outputs: { landscape: 'off', vertical: 'off' }, fps: 30, cpu: 3.2, skippedFrames: 0, record: { active: false, paused: false, timecode: '00:00:00.000' }, at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });

    // Unhealthy: the stand-in answers 503 now. The process runs on; the status says what is wrong.
    await stub('health', { unhealthy: ['no-outputs', 'high-cpu'] });
    await waitFor(() => obs.status().health?.ok === false, 5000, 'the 503 report');
    const bad = await status();
    expect(bad).toMatchObject({ state: 'running', problem: null, restarts: 0, health: { ok: false, obs: 'running', outputs: { landscape: 'error', vertical: 'error' }, cpu: 98.5 } });
    expect((await healthz()).body).toEqual({ ok: true, version: '1.2.3', studio: 'running', obs: 'running' }); // Relay's own health is Relay's

    // OBS itself crashed inside CTD OBS while its web server still answers.
    await stub('health', { unhealthy: ['crashed'] });
    await waitFor(() => obs.status().health?.obs === 'crashed', 5000, 'the crashed report');
    expect(await status()).toMatchObject({ state: 'running', health: { ok: false, obs: 'crashed' } });

    // A hang: /healthz is never answered. Relay gives up each read after 2 s and stays quick itself.
    await stub('health', { unhealthy: ['hang'] });
    const lag = lagMeter();
    await waitFor(() => obs.status().health === null, 8000, 'health to go away');
    const during = await healthz();
    expect(during).toMatchObject({ status: 200, body: { ok: true, obs: 'running' } });
    expect(during.ms).toBeLessThan(1000);
    expect(lag.stop()).toBeLessThan(500);
    expect(await status()).toMatchObject({ state: 'running', health: null, problem: null });

    await stub('health', { unhealthy: [] });
    await waitFor(() => obs.status().health?.ok === true, 8000, 'the ok report again');
  });

  it('a crash is followed by restarting, then running, with Relay and the Studio untouched', async () => {
    const before = await status();
    const studioBefore = studio.status();
    const password = obs.wsPassword();
    const key = fs.readFileSync(path.join(dataDir, 'obs-config', 'relay-identity.key'), 'utf8');
    const seen = new Set<string>();
    const relay: number[] = [];
    const watch = setInterval(() => seen.add(obs.status().state), 5);
    const poll = setInterval(() => void healthz().then((h) => relay.push(h.status === 200 && h.body.ok === true ? h.ms : Infinity)), 50);
    try {
      expect(await stub<{ crashing: boolean }>('crash', { code: 3 })).toEqual({ crashing: true });
      await waitFor(() => !alive(before.pid!), 5000, 'the crash');
      await waitFor(() => obs.status().state === 'restarting', 5000, 'restarting');
      // While it is down: the status says so, with how it went; Relay answers as ever.
      const down = await status();
      expect(down).toMatchObject({ enabled: true, state: 'restarting', pid: null, health: null, lastExit: { code: 3, signal: null } });
      expect((await healthz()).body).toEqual({ ok: true, version: '1.2.3', studio: 'running', obs: 'restarting' });
      await waitFor(() => obs.status().state === 'running', 20_000, 'running again');
    } finally {
      clearInterval(watch);
      clearInterval(poll);
    }
    const after = await status();
    expect(after).toMatchObject({ state: 'running', restarts: 1, problem: null, lastExit: { code: 3 } });
    expect(after.pid).not.toBe(before.pid);
    expect(alive(after.pid!)).toBe(true);
    expect([...seen]).toEqual(expect.arrayContaining(['restarting', 'starting', 'running']));
    await waitFor(() => obs.status().health?.ok === true, 5000, 'its health again');

    // Relay: every /healthz through the crash was 200 and ok, and quick.
    expect(relay.length).toBeGreaterThan(3);
    expect(Math.max(...relay)).toBeLessThan(1000);
    // The Studio: the same process, never restarted.
    expect(studio.status()).toMatchObject({ state: 'running', pid: studioBefore.pid, restarts: 0, lastExit: null });
    // The same password and key for the new process, and the same contract.
    expect(obs.wsPassword()).toBe(password);
    expect(fs.readFileSync(path.join(dataDir, 'obs-config', 'relay-identity.key'), 'utf8')).toBe(key);
    const state = await stub('state');
    expect(state.contract.passwordFile).toBe(path.join(dataDir, 'obs-config', 'ws-password'));
    for (const name of Object.keys(SECRETS)) expect(state.envNames).not.toContain(name);
  });

  it('restart gives a new process; stop ends it within the timeout and holds; start runs it again', async () => {
    const first = (await status()).pid!;
    const restarted = await api('POST', '/api/system/obs/restart');
    expect(restarted).toMatchObject({ status: 200, body: { state: 'starting' } });
    expect(alive(first)).toBe(false); // it had stopped before the answer came
    await waitFor(() => obs.status().state === 'running', 20_000, 'running after the restart');
    const second = (await status()).pid!;
    expect(second).not.toBe(first);

    const t0 = performance.now();
    const stopped = await api('POST', '/api/system/obs/stop');
    const took = performance.now() - t0;
    expect(stopped).toMatchObject({ status: 200, body: { enabled: true, setting: true, state: 'stopped', pid: null, health: null, problem: OBS_HELD_PROBLEM, lastExit: { code: 0, signal: null } } });
    expect(took).toBeLessThan(OBS_STOP_TIMEOUT_MS); // the stand-in quits cleanly on SIGTERM, as CTD OBS does
    expect(took).toBeLessThan(10_000);
    expect(alive(second)).toBe(false);
    expect(await listening(webPort)).toBe(false);
    expect(await listening(wsPort)).toBe(false);
    await new Promise((r) => setTimeout(r, 600)); // three restart delays: it stays stopped
    expect(await status()).toMatchObject({ state: 'stopped', pid: null });
    expect((await healthz()).body).toEqual({ ok: true, version: '1.2.3', studio: 'running', obs: 'stopped' });
    expect(studio.status()).toMatchObject({ state: 'running', restarts: 0 });

    expect(await api('POST', '/api/system/obs/start')).toMatchObject({ status: 200, body: { state: 'starting', problem: null } });
    await waitFor(() => obs.status().state === 'running', 20_000, 'running after the start');
    expect(repos.audit.list({ limit: 10 }).map((a) => a.action)).toEqual(expect.arrayContaining(['obs.settings', 'obs.restart', 'obs.stop', 'obs.start']));
  });

  it('a flood of log lines, with a line that never ends, neither fills Relay\'s log nor holds Relay up', async () => {
    // A child that writes as fast as Relay reads, on both streams, and is the stand-in besides.
    const flood = path.join(tmp, 'flood.mjs');
    fs.writeFileSync(
      flood,
      [
        "process.stdout.write('E'.repeat(4 * 1024 * 1024));",
        "const block = ('flood '.repeat(30) + '\\n').repeat(400);",
        'let written = 0;',
        // The long line first, by itself; then the flood, whose first line end is the long line's.
        'setTimeout(() => setInterval(() => { for (let i = 0; i < 8; i++) { process.stdout.write(block); process.stderr.write(block); written += 2 * block.length; } }, 2), 400);',
        `await import(${JSON.stringify(pathToFileURL(STUB).href)});`,
        '',
      ].join('\n'),
    );
    const noisy = await another('flood', { cmd: writeLauncher('ctd-obs-flood', flood) });
    const heapBefore = process.memoryUsage().heapUsed;
    const lag = lagMeter();
    const relay: number[] = [];
    const poll = setInterval(() => void healthz().then((h) => relay.push(h.status === 200 ? h.ms : Infinity)), 50);
    const t0 = Date.now();
    try {
      noisy.obs.start();
      await waitFor(() => noisy.obs.status().state === 'running', 20_000, 'the flooding child to run');
      await waitFor(() => noisy.obs.status().health?.ok === true, 10_000, 'its health'); // its /healthz is still read
      await new Promise((r) => setTimeout(r, 1500));
    } finally {
      clearInterval(poll);
    }
    const seconds = (Date.now() - t0) / 1000;
    const worstLag = lag.stop();
    await noisy.obs.stop();

    const lines = noisy.lines();
    const fromChild = lines.filter((l) => l.stream === 'stdout' || l.stream === 'stderr');
    const dropped = lines.filter((l) => typeof l.droppedBytes === 'number');
    // At most 500 lines a second reach the log, however much was written.
    expect(fromChild.length).toBeGreaterThan(100);
    expect(fromChild.length).toBeLessThanOrEqual(500 * (Math.ceil(seconds) + 2));
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped.length).toBeLessThanOrEqual(Math.ceil(seconds) + 3); // and it is said at most once a second
    const droppedBytes = dropped.reduce((n, l) => n + (l.droppedBytes as number), 0);
    expect(droppedBytes).toBeGreaterThan(8 * 1024 * 1024); // megabytes went by unlogged
    // The 4 MiB line without an end is in the log once, cut to what a log line holds.
    const longest = Math.max(...fromChild.map((l) => String(l.msg).length));
    expect(longest).toBeLessThanOrEqual(8193);
    expect(fromChild.filter((l) => String(l.msg).startsWith('EEEE'))).toHaveLength(1);
    // Relay was never held up: its own timers and its /healthz stayed quick, its memory did not take the flood in.
    expect(worstLag).toBeLessThan(1000);
    expect(relay.length).toBeGreaterThan(10);
    expect(Math.max(...relay)).toBeLessThan(2000);
    expect(process.memoryUsage().heapUsed - heapBefore).toBeLessThan(200 * 1024 * 1024);
    // The Studio and the other CTD OBS never noticed.
    expect(studio.status()).toMatchObject({ state: 'running', restarts: 0 });
    expect(obs.status()).toMatchObject({ state: 'running' });
  }, 60_000);

  it('a child that ignores SIGTERM is killed when its time to stop is up', async () => {
    const stuck = await another('stuck', { env: { CTD_OBS_STUB_IGNORE_SIGTERM: '1' }, stopTimeoutMs: 1500 });
    stuck.obs.start();
    await waitFor(() => stuck.obs.status().state === 'running', 20_000, 'the stuck child to run');
    const pid = stuck.obs.status().pid!;
    const t0 = performance.now();
    await stuck.obs.stop();
    const took = performance.now() - t0;
    expect(took).toBeGreaterThanOrEqual(1400);
    expect(took).toBeLessThan(6000);
    expect(alive(pid)).toBe(false);
    expect(stuck.obs.status()).toMatchObject({ pid: null, lastExit: { code: null, signal: 'SIGKILL' } });
    expect(stuck.lines().some((l) => /did not stop in time; killing it/.test(String(l.msg)))).toBe(true);
    expect(await listening(stuck.ports.web)).toBe(false);
  });

  it('exit code 78 from the child is a configuration error: not restarted, a clear problem, its own words in the log', async () => {
    // The stand-in refuses a bind address that is not loopback: obs-websocket and CTD OBS Web are never on the network.
    const bad = await another('config', { env: { CTD_OBS_BIND: '192.0.2.1' } });
    bad.obs.start();
    await waitFor(() => bad.obs.status().state === 'stopped', 20_000, 'stopped');
    await new Promise((r) => setTimeout(r, 1200)); // several restart delays
    expect(bad.obs.status()).toMatchObject({ enabled: true, state: 'stopped', pid: null, restarts: 0, health: null, problem: OBS_CONFIG_PROBLEM, lastExit: { code: 78, signal: null } });
    expect(bad.lines().filter((l) => /CTD OBS starting/.test(String(l.msg)))).toHaveLength(1);
    expect(bad.lines().some((l) => l.stream === 'stderr' && /CTD_OBS_BIND must be a loopback address/.test(String(l.msg)))).toBe(true);
    expect(await listening(bad.ports.web)).toBe(false);
    // An admin's restart tries again (and gets the same answer while the setting is wrong).
    await bad.obs.restart();
    await waitFor(() => bad.lines().filter((l) => /CTD OBS starting/.test(String(l.msg))).length === 2 && bad.obs.status().state === 'stopped', 20_000, 'the second try');
    expect(bad.obs.status().problem).toBe(OBS_CONFIG_PROBLEM);
  });

  it('switched off, it is gone: no process, no listener, and the answers are as before', async () => {
    const pid = (await status()).pid!;
    const off = await api('PUT', '/api/system/obs', admin, { enabled: false });
    expect(off).toMatchObject({ status: 200, body: { enabled: false, setting: false, state: 'disabled', pid: null, health: null, problem: null } });
    expect(alive(pid)).toBe(false);
    expect(await listening(webPort)).toBe(false);
    expect(await listening(wsPort)).toBe(false);
    expect((await healthz()).body).toEqual({ ok: true, version: '1.2.3', studio: 'running' });
    await new Promise((r) => setTimeout(r, 500));
    expect(await status()).toMatchObject({ state: 'disabled', pid: null });
    // The files stay for the next time it is switched on (the same password).
    expect(fs.readdirSync(path.join(dataDir, 'obs-config')).sort()).toEqual(['relay-identity.key', 'ws-password']);
  });

  it('nothing secret reached Relay\'s log: not the password, not the key, not one of Relay\'s own secrets', () => {
    const password = fs.readFileSync(path.join(dataDir, 'obs-config', 'ws-password'), 'utf8').trim();
    const key = fs.readFileSync(path.join(dataDir, 'obs-config', 'relay-identity.key'), 'utf8').trim();
    const everything = logLines.filter((l) => l.case !== 'flood').map((l) => JSON.stringify(l)).join('\n');
    expect(logLines.length).toBeGreaterThan(20);
    expect(everything).toContain('CTD OBS is running');
    expect(everything).toContain('[ctd-obs-stub]'); // the child's own lines are in Relay's log
    for (const secret of [password, key, ...Object.values(SECRETS)]) expect(everything).not.toContain(secret);
  });
});
