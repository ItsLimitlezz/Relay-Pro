// The OBS child's configuration and state, as Relay Pro Max's seams page asks for them
// (docs/relay-pro/MAX-INTEGRATION.md), each with its own proof. With a stand-in child process (no
// program is run): off means inert; the environment is an allow-list with a typed way in for other
// parts; the files under DATA_DIR and their modes; SIGKILL after 30 s for this child while the
// Studio keeps 10 s; exit code 78; an admin's start, stop and restart; and nothing secret on the
// status or in the log. The real stand-in CTD OBS runs in obs.e2e.test.ts.

import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import { createStudio } from './index.js';
import { parseObsHealth } from './obs-health.js';
import {
  createObs,
  DEFAULT_OBS_COMMAND,
  describeObs,
  OBS_CONFIG_PROBLEM,
  OBS_FIXED_ENV,
  OBS_HELD_PROBLEM,
  OBS_SILENT_STOP_TIMEOUT_MS,
  isCrashExit,
  isObsExitedCrashLine,
  OBS_SETTINGS_KEY,
  OBS_STOP_TIMEOUT_MS,
  type CreateObsOptions,
  type Obs,
  type ObsChildEnv,
  type ObsChildEnvVars,
  type ObsRelayLinkEnv,
} from './obs.js';
import { DEFAULT_STOP_TIMEOUT_MS, type StudioSupervisorOptions } from './supervisor.js';
import { waitFor } from './test-helpers.js';
import { VerticalCrop, WAITING_FOR_LANDSCAPE } from '../media/vertical-crop.js';

const isWindows = process.platform === 'win32';
const mode = (file: string): number => fs.statSync(file).mode & 0o777;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A child process that does nothing: it "exits" when killed (a stubborn one only on SIGKILL), or when the test says so. */
class FakeChild extends EventEmitter {
  static nextPid = 60_000;
  pid: number | undefined = FakeChild.nextPid++;
  stdout = new PassThrough();
  stderr = new PassThrough();
  signals: string[] = [];
  exited = false;
  constructor(public stubborn = false) {
    super();
  }
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.signals.push(signal);
    if (!this.stubborn || signal === 'SIGKILL') setImmediate(() => this.exit(null, signal));
    return true;
  }
  exit(code: number | null, signal: string | null = null): void {
    if (this.exited) return;
    this.exited = true;
    this.stdout.end();
    this.stderr.end();
    this.emit('exit', code, signal);
  }
}

interface Spawned {
  command: string;
  args: string[];
  options: SpawnOptions;
  child: FakeChild;
}

interface Line {
  level: string;
  obj: unknown;
  msg: string;
}

function memSettings() {
  const map = new Map<string, unknown>();
  return {
    map,
    get<T>(key: string, fallback: T): T {
      return map.has(key) ? (map.get(key) as T) : fallback;
    },
    set(key: string, value: unknown) {
      map.set(key, value);
    },
  };
}

function captureLog() {
  const lines: Line[] = [];
  const at = (level: string) => (obj: unknown, msg?: string) => {
    lines.push(typeof obj === 'string' ? { level, obj: {}, msg: obj } : { level, obj, msg: msg ?? '' });
  };
  return { log: { info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') } as unknown as StudioSupervisorOptions['log'], lines };
}

const GOOD = () => parseObsHealth({ ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'live' }, fps: 30, cpu: 3, skippedFrames: 0 }, new Date().toISOString());

let dataDir: string;
const made: Obs[] = [];
beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-sup-'));
});
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(made.splice(0).map((o) => o.stop()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** `real`: supervisor options left as CTD OBS really has them (the command from RELAY_PRO_OBS_CMD, the 30 s to stop). */
function setup(opts: { env?: NodeJS.ProcessEnv; stubborn?: boolean; exitCodes?: (number | undefined)[]; dir?: string; real?: ('command' | 'stopTimeoutMs')[] } & Partial<CreateObsOptions> = {}) {
  const { env: extraEnv, stubborn, exitCodes, supervisor, dir, real, ...rest } = opts;
  const spawned: Spawned[] = [];
  const settings = memSettings();
  const timings: Partial<StudioSupervisorOptions> = {
    command: process.execPath, // an existing file, so the "not found" check passes; spawn is a stand-in
    stopTimeoutMs: 200,
  };
  for (const name of real ?? []) delete timings[name];
  const obs = createObs({
    config: { dataDir: dir ?? dataDir, logLevel: 'info' },
    log: silentLog,
    env: { PATH: '/usr/bin', HOME: '/home/relay', ...extraEnv },
    settings,
    healthIntervalMs: 20,
    fetchHealth: async () => GOOD(),
    ...rest,
    supervisor: {
      ...timings,
      readyIntervalMs: 10,
      backoff: { initialMs: 20, maxMs: 80, resetAfterMs: 60_000 },
      spawn: (command: string, args: string[], options: SpawnOptions) => {
        const child = new FakeChild(stubborn);
        const code = exitCodes?.[spawned.length];
        spawned.push({ command, args, options, child });
        if (code !== undefined) setImmediate(() => child.exit(code));
        return child as unknown as ChildProcess;
      },
      ...supervisor,
    },
  });
  made.push(obs);
  return { obs, spawned, settings };
}

const running = (obs: Obs) => waitFor(() => obs.status().state === 'running', 5000, 'running');

describe('off means inert', () => {
  it('with the feature off: no process, nothing written under DATA_DIR, whatever an admin presses but the switch', async () => {
    const { obs, spawned, settings } = setup({ env: { CTD_OBS_THEME: 'dark', RELAY_PRO_OBS: '0' } });
    obs.start();
    await obs.startNow();
    await obs.restart();
    await obs.stopNow();
    await sleep(60);
    expect(spawned).toHaveLength(0);
    expect(fs.readdirSync(dataDir)).toEqual([]);
    expect(settings.map.size).toBe(0);
    expect(obs.wsPassword()).toBeNull();
    expect(obs.status()).toMatchObject({ enabled: false, forced: false, setting: false, state: 'disabled', pid: null, problem: null, lastExit: null, health: null, restarts: 0 });
    await obs.stop();
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('created but never started (Relay not listening yet): nothing, even when it is switched on', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' } });
    await sleep(40);
    expect(spawned).toHaveLength(0);
    expect(fs.readdirSync(dataDir)).toEqual([]);
    expect(obs.status()).toMatchObject({ enabled: true, pid: null });
  });

  it('the switch: RELAY_PRO_OBS forces it on; else the setting relayPro.obs = { enabled }', async () => {
    expect(OBS_SETTINGS_KEY).toBe('relayPro.obs');
    const { obs, spawned, settings } = setup();
    obs.start();
    await obs.setEnabled(true);
    expect([...settings.map.entries()]).toEqual([['relayPro.obs', { enabled: true }]]);
    await running(obs);
    expect(spawned).toHaveLength(1);
    await obs.setEnabled(false);
    expect([...settings.map.entries()]).toEqual([['relayPro.obs', { enabled: false }]]);
    expect(obs.status().state).toBe('disabled');
    // Anything but { enabled: true } in the setting is off.
    for (const junk of [null, true, 'on', 1, {}, { enabled: 'true' }, { enabled: 1 }, []]) {
      settings.map.set('relayPro.obs', junk);
      expect(obs.status().enabled, JSON.stringify(junk)).toBe(false);
    }
  });

  it('the command: RELAY_PRO_OBS_CMD, by default the image\'s /opt/ctd-obs/bin/ctd-obs-server, with no arguments', async () => {
    expect(DEFAULT_OBS_COMMAND).toBe('/opt/ctd-obs/bin/ctd-obs-server');
    expect(setup().obs.config.command).toBe('/opt/ctd-obs/bin/ctd-obs-server');
    // CTD_OBS_BIN (the seams page's first name for it) is not read: it is one more CTD_OBS_* for the child.
    expect(setup({ env: { CTD_OBS_BIN: '/elsewhere/obs' } }).obs.config.command).toBe('/opt/ctd-obs/bin/ctd-obs-server');
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1', RELAY_PRO_OBS_CMD: process.execPath }, real: ['command'] });
    obs.start();
    await running(obs);
    expect(spawned[0]).toMatchObject({ command: process.execPath, args: [] });
  });
});

describe('the child\'s environment is an allow-list', () => {
  // Relay's own secrets as they are set on a container, and the Studio's.
  const SECRETS = {
    TUNNEL_TOKEN: 'tunnel-token-value-0001',
    MASTER_KEY: 'master-key-value-0002',
    RELAY_SECRET: 'relay-secret-value-0003',
    KICK_PUSHER_KEY: 'platform-key-value-0004',
    TWITCH_CLIENT_SECRET: 'platform-secret-value-0005',
    SKP_MASTER_KEY: 'overlay-master-key-value-0006',
    SKP_GITHUB_TOKEN: 'overlay-github-token-value-0007',
    SKP_RELAY_INTERNAL_TOKEN_FILE: '/data/overlay-config/relay-internal.token',
    DATA_DIR: '/data',
    ADMIN_PASSWORD: 'admin-password-value-0008',
  };

  it('a Relay secret in the parent environment does not reach the child: not by name, not by value, not in argv', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1', RELAY_PRO_OBS_CMD: process.execPath, ...SECRETS, CTD_OBS_THEME: 'dark', LANG: 'C.UTF-8', TZ: 'UTC' } });
    obs.start();
    await running(obs);
    const { args, options } = spawned[0]!;
    const env = options.env!;
    for (const name of Object.keys(SECRETS)) expect(env, name).not.toHaveProperty(name);
    const everything = JSON.stringify({ env, args });
    for (const value of Object.values(SECRETS).filter((v) => v !== '/data')) expect(everything).not.toContain(value);
    // What it does get: the OS's few, the operator's CTD_OBS_*, the contract's seven, the log level. Nothing else.
    expect(Object.keys(env).sort()).toEqual(['CTD_OBS_LOG_LEVEL', 'CTD_OBS_THEME', 'HOME', 'LANG', 'PATH', 'TZ', ...OBS_FIXED_ENV].sort());
    expect(Object.keys(env).filter((n) => n.startsWith('RELAY_') || n.startsWith('SKP_'))).toEqual([]);
    expect(args).toEqual([]);
    // The files' paths are given, never what is in them.
    const password = obs.wsPassword()!;
    const key = fs.readFileSync(env.CTD_OBS_IDENTITY_FILE!, 'utf8').trim();
    expect(password.length).toBeGreaterThanOrEqual(32);
    expect(everything).not.toContain(password);
    expect(everything).not.toContain(key);
  });

  it('the typed way in for another part: CTD_OBS_RELAY_URL, CTD_OBS_RELAY_TOKEN_FILE and CTD_OBS_RELAY_PROFILE, read at every start', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1', CTD_OBS_RELAY_URL: 'http://192.0.2.7:1/api/v1', CTD_OBS_RELAY_PROFILE: 'from-the-container' } });
    let port = 41000;
    const link = (): ObsRelayLinkEnv => ({ CTD_OBS_RELAY_URL: `http://127.0.0.1:${++port}/api/v1`, CTD_OBS_RELAY_TOKEN_FILE: path.join(dataDir, 'obs-config', 'relay-internal.token') });
    obs.addChildEnv(link);
    obs.start();
    await running(obs);
    // Relay's own value wins over one set on the container; a variable Relay doesn't give is passed on.
    expect(spawned[0]!.options.env).toMatchObject({
      CTD_OBS_RELAY_URL: 'http://127.0.0.1:41001/api/v1',
      CTD_OBS_RELAY_TOKEN_FILE: path.join(dataDir, 'obs-config', 'relay-internal.token'),
      CTD_OBS_RELAY_PROFILE: 'from-the-container',
    });
    obs.addChildEnv((): ObsRelayLinkEnv => ({ ...link(), CTD_OBS_RELAY_PROFILE: 'main' }));
    await obs.restart();
    await waitFor(() => spawned.length === 2, 2000, 'the restart');
    expect(spawned[1]!.options.env).toMatchObject({ CTD_OBS_RELAY_URL: 'http://127.0.0.1:41003/api/v1', CTD_OBS_RELAY_PROFILE: 'main' });
  });

  it('that way in takes CTD_OBS_* names only, and never one of the contract\'s seven', async () => {
    // @ts-expect-error a name that isn't CTD_OBS_* does not type-check where the variables are written down
    const leak: ObsChildEnvVars = { TUNNEL_TOKEN: 'x' };
    const wrong: ObsChildEnv = () => leak;
    const fixed: ObsChildEnv = () => ({ CTD_OBS_WS_PASSWORD_FILE: '/tmp/known-password', CTD_OBS_IDENTITY_FILE: '/tmp/known-key', CTD_OBS_WEB_PORT: '80', CTD_OBS_SUPERVISED: '0', CTD_OBS_DATA_DIR: '/', CTD_OBS_WS_PORT: '81', CTD_OBS_WEB_BASE_PATH: '/' });
    // A part that gets past the types (a cast, a spread of process.env, an arrow function's
    // unannotated result) is stopped at run time too.
    const sloppy = (() => ({ ...process.env, MASTER_KEY: 'leak', NODE_OPTIONS: '--require /tmp/x.js', LD_PRELOAD: '/tmp/x.so', CTD_OBS_FEED_LANDSCAPE: 'srt://127.0.0.1:8890' })) as unknown as ObsChildEnv;
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' }, childEnv: [wrong] });
    obs.addChildEnv(fixed);
    obs.addChildEnv(sloppy);
    obs.start();
    await running(obs);
    const env = spawned[0]!.options.env!;
    expect(Object.keys(env).sort()).toEqual(['CTD_OBS_FEED_LANDSCAPE', 'CTD_OBS_LOG_LEVEL', 'HOME', 'PATH', ...OBS_FIXED_ENV].sort());
    expect(env).toMatchObject({
      PATH: '/usr/bin',
      CTD_OBS_SUPERVISED: '1',
      CTD_OBS_DATA_DIR: path.join(dataDir, 'obs'),
      CTD_OBS_WEB_PORT: '4860',
      CTD_OBS_WEB_BASE_PATH: '/obs',
      CTD_OBS_WS_PORT: '4455',
      CTD_OBS_WS_PASSWORD_FILE: path.join(dataDir, 'obs-config', 'ws-password'),
      CTD_OBS_IDENTITY_FILE: path.join(dataDir, 'obs-config', 'relay-identity.key'),
    });
  });
});

describe('files under DATA_DIR', () => {
  it('obs/ and obs-config/ (0700), ws-password and relay-identity.key (0600), and nothing else', async () => {
    const { obs } = setup({ env: { RELAY_PRO_OBS: '1' } });
    obs.start();
    await running(obs);
    expect(fs.readdirSync(dataDir).sort()).toEqual(['obs', 'obs-config']);
    expect(fs.readdirSync(path.join(dataDir, 'obs'))).toEqual([]); // CTD OBS's own: Relay writes nothing in it
    expect(fs.readdirSync(path.join(dataDir, 'obs-config')).sort()).toEqual(['relay-identity.key', 'ws-password']);
    if (!isWindows) {
      expect(mode(path.join(dataDir, 'obs'))).toBe(0o700);
      expect(mode(path.join(dataDir, 'obs-config'))).toBe(0o700);
      expect(mode(path.join(dataDir, 'obs-config', 'ws-password'))).toBe(0o600);
      expect(mode(path.join(dataDir, 'obs-config', 'relay-identity.key'))).toBe(0o600);
    }
    expect(fs.readFileSync(path.join(dataDir, 'obs-config', 'ws-password'), 'utf8')).toMatch(/^[A-Za-z0-9_-]{43}\n$/);
    expect(fs.readFileSync(path.join(dataDir, 'obs-config', 'relay-identity.key'), 'utf8')).toMatch(/^[0-9a-f]{64}\n$/);
  });

  it('the identity key is the OBS child\'s own: another file and another secret than the Studio\'s', async () => {
    const overlayDir = path.join(dataDir, 'overlay-src');
    fs.mkdirSync(path.join(overlayDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(overlayDir, 'src', 'main.js'), '');
    const studioChildren: FakeChild[] = [];
    const studio = createStudio({
      config: { dataDir, ffmpegBin: 'ffmpeg', logLevel: 'info' },
      log: silentLog,
      env: { PATH: '/usr/bin', OVERLAY_DIR: overlayDir },
      supervisor: {
        ready: async () => true,
        readyIntervalMs: 10,
        spawn: () => {
          const child = new FakeChild();
          studioChildren.push(child);
          return child as unknown as ChildProcess;
        },
      },
    });
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' } });
    try {
      studio.start();
      obs.start();
      await running(obs);
      await waitFor(() => studio.status().state === 'running', 5000, 'the Studio');
      const studioKeyFile = path.join(dataDir, 'overlay-config', 'relay-identity.key');
      const obsKeyFile = path.join(dataDir, 'obs-config', 'relay-identity.key');
      expect(studio.identity.file).toBe(studioKeyFile);
      expect(obs.identity.file).toBe(obsKeyFile);
      expect(spawned[0]!.options.env!.CTD_OBS_IDENTITY_FILE).toBe(obsKeyFile);
      const studioKey = fs.readFileSync(studioKeyFile, 'utf8').trim();
      const obsKey = fs.readFileSync(obsKeyFile, 'utf8').trim();
      expect(studioKey).toMatch(/^[0-9a-f]{64}$/);
      expect(obsKey).toMatch(/^[0-9a-f]{64}$/);
      expect(obsKey).not.toBe(studioKey);
      // Neither child is told where the other's key is.
      expect(JSON.stringify(spawned[0]!.options.env)).not.toContain('overlay-config');

      // A header signed for one child does not verify with the other's key.
      const req = { user: { id: 'u1', username: 'ann', role: 'admin' }, authSession: { id: 's1' }, method: 'GET' } as unknown as Parameters<Obs['identity']['headersFor']>[0];
      const forObs = obs.identity.headersFor(req, '/whoami')['x-relaypro-identity']!;
      const forStudio = studio.identity.headersFor(req, '/whoami')['x-relaypro-identity']!;
      expect(forObs.split('.')).toHaveLength(3);
      const mac = (header: string, keyHex: string) => {
        const [v, payload] = header.split('.') as [string, string, string];
        return crypto.createHmac('sha256', Buffer.from(keyHex, 'hex')).update(`${v}.${payload}`).digest('base64url');
      };
      expect(mac(forObs, obsKey)).toBe(forObs.split('.')[2]);
      expect(mac(forObs, studioKey)).not.toBe(forObs.split('.')[2]);
      expect(mac(forStudio, obsKey)).not.toBe(forStudio.split('.')[2]);
    } finally {
      await studio.stop();
    }
  });

  it('the password and the key survive a restart of the child and of Relay', async () => {
    const first = setup({ env: { RELAY_PRO_OBS: '1' } });
    first.obs.start();
    await running(first.obs);
    const password = first.obs.wsPassword()!;
    const key = fs.readFileSync(first.obs.config.identityFile, 'utf8');
    first.spawned[0]!.child.exit(1); // the child restarts
    await waitFor(() => first.spawned.length === 2, 2000, 'the restart');
    expect(first.obs.wsPassword()).toBe(password);
    await first.obs.stop(); // Relay restarts
    const second = setup({ env: { RELAY_PRO_OBS: '1' } });
    expect(second.obs.wsPassword()).toBe(password); // readable before the child starts again
    second.obs.start();
    await running(second.obs);
    expect(second.obs.wsPassword()).toBe(password);
    expect(fs.readFileSync(second.obs.config.identityFile, 'utf8')).toBe(key);
  });

  it('the password file is never empty and never readable by others when the child starts', async () => {
    const cfg = path.join(dataDir, 'obs-config');
    const file = path.join(cfg, 'ws-password');
    for (const content of ['', '\n', '   \n', 'short', 'has spaces in it and is long enough to pass a length check', `${'x'.repeat(200)}\n`]) {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.mkdirSync(cfg, { recursive: true, mode: 0o755 });
      fs.mkdirSync(path.join(dataDir, 'obs'), { mode: 0o777 });
      fs.writeFileSync(file, content, { mode: 0o644 });
      if (!isWindows) fs.chmodSync(file, 0o644);
      const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' } });
      expect(obs.wsPassword(), JSON.stringify(content)).toBeNull(); // rubbish is never handed out as the password
      obs.start();
      await running(obs);
      expect(spawned).toHaveLength(1);
      expect(fs.readFileSync(file, 'utf8'), JSON.stringify(content)).toMatch(/^[A-Za-z0-9_-]{43}\n$/);
      expect(obs.wsPassword()).toBe(fs.readFileSync(file, 'utf8').trim());
      if (!isWindows) {
        expect(mode(file)).toBe(0o600);
        expect(mode(cfg)).toBe(0o700);
        expect(mode(path.join(dataDir, 'obs'))).toBe(0o700);
      }
      await obs.stop();
    }
  });

  it('a good password someone made world-readable is kept and closed again (0600)', async () => {
    const first = setup({ env: { RELAY_PRO_OBS: '1' } });
    first.obs.start();
    await running(first.obs);
    const password = first.obs.wsPassword()!;
    await first.obs.stop();
    if (!isWindows) {
      fs.chmodSync(first.obs.config.passwordFile, 0o666);
      fs.chmodSync(first.obs.config.identityFile, 0o644);
      fs.chmodSync(first.obs.config.configDir, 0o755);
    }
    const second = setup({ env: { RELAY_PRO_OBS: '1' } });
    second.obs.start();
    await running(second.obs);
    expect(second.obs.wsPassword()).toBe(password);
    if (!isWindows) {
      expect(mode(second.obs.config.passwordFile)).toBe(0o600);
      expect(mode(second.obs.config.identityFile)).toBe(0o600);
      expect(mode(second.obs.config.configDir)).toBe(0o700);
    }
  });
});

describe('stopping', () => {
  it('SIGTERM, then SIGKILL after 30 s for this child; the Studio keeps 10 s', async () => {
    expect(OBS_STOP_TIMEOUT_MS).toBe(30_000);
    expect(DEFAULT_STOP_TIMEOUT_MS).toBe(10_000);
    vi.useFakeTimers();
    const overlayDir = path.join(dataDir, 'overlay-src');
    fs.mkdirSync(path.join(overlayDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(overlayDir, 'src', 'main.js'), '');
    const studioChild = new FakeChild(true);
    const studio = createStudio({
      config: { dataDir, ffmpegBin: 'ffmpeg', logLevel: 'info' },
      log: silentLog,
      env: { PATH: '/usr/bin', OVERLAY_DIR: overlayDir },
      supervisor: { ready: async () => true, spawn: () => studioChild as unknown as ChildProcess },
    });
    // The real stop time for CTD OBS: no stopTimeoutMs from the test.
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' }, stubborn: true, real: ['stopTimeoutMs'] });
    studio.start();
    obs.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(obs.status().state).toBe('running');
    expect(studio.status().state).toBe('running');
    const obsChild = spawned[0]!.child;

    let obsStopped = false;
    let studioStopped = false;
    void obs.stop().then(() => (obsStopped = true));
    void studio.stop().then(() => (studioStopped = true));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(obsChild.signals).toEqual(['SIGTERM']);
    expect(studioChild.signals).toEqual(['SIGTERM']);
    await vi.advanceTimersByTimeAsync(2);
    expect(studioChild.signals).toEqual(['SIGTERM', 'SIGKILL']); // the Studio: 10 s
    expect(obsChild.signals).toEqual(['SIGTERM']); // CTD OBS is still given time
    expect(studioStopped).toBe(true);
    await vi.advanceTimersByTimeAsync(19_997);
    expect(obsChild.signals).toEqual(['SIGTERM']); // 29.998 s
    expect(obsStopped).toBe(false);
    await vi.advanceTimersByTimeAsync(3);
    expect(obsChild.signals).toEqual(['SIGTERM', 'SIGKILL']); // 30 s
    await vi.advanceTimersByTimeAsync(1);
    expect(obsStopped).toBe(true);
    expect(obs.status()).toMatchObject({ pid: null, lastExit: { signal: 'SIGKILL' } });
  });

  it('a child that stops by itself on SIGTERM is not killed, and nothing waits out the 30 s', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' }, real: ['stopTimeoutMs'] });
    obs.start();
    await running(obs);
    const t0 = Date.now();
    await obs.stop();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(spawned[0]!.child.signals).toEqual(['SIGTERM']);
  });
});

describe('exit code 78 is a configuration error', () => {
  it('no restart, a clear problem on the status; an admin\'s restart or start tries again', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' }, exitCodes: [78, 78, undefined] });
    obs.start();
    await waitFor(() => obs.status().state === 'stopped', 2000, 'stopped');
    await sleep(400); // twenty times the first restart delay: it is not restarted
    expect(spawned).toHaveLength(1);
    expect(obs.status()).toMatchObject({ enabled: true, state: 'stopped', pid: null, restarts: 0, health: null, lastExit: { code: 78, signal: null }, problem: OBS_CONFIG_PROBLEM });
    expect(OBS_CONFIG_PROBLEM).toMatch(/configuration error \(exit code 78\).*not restarted.*CTD_OBS_\*.*restart CTD OBS/);
    expect(obs.apiStatus()).toMatchObject({ state: 'stopped', problem: OBS_CONFIG_PROBLEM });

    // Forced on, so the switch can't be flipped: restart is how it is tried again.
    expect((await obs.restart()).state).toBe('starting');
    await waitFor(() => obs.status().state === 'stopped', 2000, 'stopped again');
    expect(spawned).toHaveLength(2);
    expect(obs.status().problem).toBe(OBS_CONFIG_PROBLEM);

    await obs.startNow(); // fixed meanwhile: the third start stays up
    await running(obs);
    expect(spawned).toHaveLength(3);
    expect(obs.status()).toMatchObject({ state: 'running', problem: null });
  });

  it('any other exit code is restarted', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' }, exitCodes: [1, 77, 79, 139, undefined] });
    obs.start();
    await waitFor(() => spawned.length === 5 && obs.status().state === 'running', 5000, 'the fifth start');
    expect(obs.status()).toMatchObject({ restarts: 4, problem: null });
  });
});

describe('health belongs to the process that gave it', () => {
  it('after a crash the new process starts with no health: the last one\'s report is not shown for it', async () => {
    let answers = true;
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' }, fetchHealth: async () => (answers ? GOOD() : null), healthIntervalMs: 10_000 });
    obs.start();
    await running(obs);
    expect(obs.status().health).toMatchObject({ ok: true });
    answers = false; // the next process is slow to come up
    spawned[0]!.child.exit(1);
    await waitFor(() => spawned.length === 2 && obs.status().state === 'starting', 2000, 'the new process');
    expect(obs.status()).toMatchObject({ state: 'starting', pid: spawned[1]!.child.pid, health: null });
    answers = true;
    await running(obs);
    expect(obs.status().health).toMatchObject({ ok: true });
  });
});

describe('a hung child: there, but answering nothing', () => {
  const hung = (o: Partial<CreateObsOptions> & { stubborn?: boolean } = {}) => {
    const state = { answers: true };
    const cap = captureLog();
    const made = setup({ env: { RELAY_PRO_OBS: '1' }, fetchHealth: async () => (state.answers ? GOOD() : null), healthIntervalMs: 15, silentRestartMs: 90, log: cap.log, ...o });
    return { ...made, state, lines: cap.lines };
  };

  it('its status says when Relay makes the vertical input from landscape, only while it is switched on', async () => {
    const { obs } = setup({ env: { RELAY_PRO_OBS: '1' } });
    expect('verticalFromLandscape' in obs.status()).toBe(false); // nobody to ask: the field is not there
    let made: { state: 'running'; message: null } | null = null;
    obs.setVerticalSource(() => made);
    expect('verticalFromLandscape' in obs.status()).toBe(false);
    made = { state: 'running', message: null };
    expect(obs.status().verticalFromLandscape).toEqual({ state: 'running', message: null });
    const off = setup({ env: {} }).obs;
    off.setVerticalSource(() => made);
    expect('verticalFromLandscape' in off.status()).toBe(false);
  });

  it('health listeners hear every read that is kept; lookSoon reads again within the second, not at the next regular read', async () => {
    let canvas = true;
    const { obs } = setup({
      env: { RELAY_PRO_OBS: '1' },
      fetchHealth: async () => ({ ...GOOD(), renderer: 'software' as const, verticalCanvas: canvas }),
      healthIntervalMs: 60_000, // the regular read never comes during this test
      lookSoonMs: [20, 60, 120],
    });
    let heard = 0;
    obs.onHealth(() => heard++);
    obs.onHealth(() => {
      throw new Error('a listener that fails stops nothing');
    });
    obs.lookSoon(); // not running yet: nothing is scheduled
    obs.start();
    await running(obs);
    const before = heard;
    expect(obs.status().health?.verticalCanvas).toBe(true);
    canvas = false; // someone switched the vertical canvas off
    await sleep(150);
    expect(obs.status().health?.verticalCanvas).toBe(true); // nobody looked: the regular read is a minute away
    expect(heard).toBe(before);
    obs.lookSoon();
    obs.lookSoon(); // a burst under way is not started again
    await waitFor(() => obs.status().health?.verticalCanvas === false, 1000, 'the early read');
    await sleep(250);
    expect(heard - before).toBe(3); // one burst of three reads, each heard
    obs.lookSoon(); // over: a new one may start
    await sleep(250);
    expect(heard - before).toBe(6);
    await obs.stop();
    obs.lookSoon();
    await sleep(150);
    expect(heard - before).toBe(6); // stopped: nothing is read
  });

  it('watched closely, its health is read every half second and not only at the regular read; not watched, it is not', async () => {
    let reads = 0;
    let closely = false;
    const { obs } = setup({
      env: { RELAY_PRO_OBS: '1' },
      fetchHealth: async () => {
        reads++;
        return GOOD();
      },
      healthIntervalMs: 60_000,
      closeWatchMs: 20,
    });
    obs.setWatchClosely(() => closely);
    obs.start();
    await running(obs);
    const before = reads;
    await sleep(150);
    expect(reads).toBe(before); // not watched closely: the regular read is a minute away
    closely = true;
    await waitFor(() => reads >= before + 3, 1000, 'the close reads');
    closely = false;
    await sleep(60);
    const after = reads;
    await sleep(150);
    expect(reads).toBe(after);
    // A watcher that fails is taken as "no".
    obs.setWatchClosely(() => {
      throw new Error('no');
    });
    await sleep(100);
    expect(reads).toBe(after);
    await obs.stop();
  });

  it('wired as main.ts wires it, the status and the vertical picture ask each other once, not without end', async () => {
    const { obs } = setup({ env: { RELAY_PRO_OBS: '1' }, fetchHealth: async () => ({ ...GOOD(), renderer: 'software' as const, verticalCanvas: false }), healthIntervalMs: 15 });
    const crop = new VerticalCrop({
      config: { rtmpPort: 1935, ffmpegBin: 'ffmpeg' },
      log: silentLog,
      obs: () => obs.status(), // the crop reads CTD OBS's status…
      linked: () => true,
      obsSends: () => false,
      routed: () => false,
      slugOf: () => null,
      feed: () => ({ online: false, video: null, audio: null }),
      readUrl: () => 'rtmp://127.0.0.1:1935/live/landscape',
      noTimer: true,
    });
    obs.setVerticalSource((status) => crop.status(status)); // …and that status reads the crop
    obs.start();
    await running(obs);
    await waitFor(() => obs.status().health?.renderer === 'software', 2000, 'the health report');
    expect(obs.status().verticalFromLandscape).toEqual({ state: 'waiting', message: WAITING_FOR_LANDSCAPE });
    crop.check();
    expect(crop.status()).toEqual({ state: 'waiting', message: WAITING_FOR_LANDSCAPE });
    await obs.stop();
  });

  it('is restarted once it has been silent long enough and sends nothing into Relay; it counts as a restart', async () => {
    const { obs, spawned, state, lines } = hung();
    obs.setSendingCheck(() => false);
    obs.start();
    await running(obs);
    await sleep(150); // answering: never touched, however long
    expect(spawned).toHaveLength(1);

    state.answers = false;
    await sleep(50);
    expect(spawned).toHaveLength(1); // not yet: one slow answer is not a hang
    await waitFor(() => spawned.length === 2, 2000, 'the restart');
    expect(spawned[0]!.child.signals).toEqual(['SIGTERM']);
    state.answers = true;
    await running(obs);
    expect(obs.status()).toMatchObject({ state: 'running', pid: spawned[1]!.child.pid, restarts: 1, problem: null });
    expect(lines.filter((l) => l.level === 'warn' && l.msg.includes('not answering'))).toHaveLength(1);
    await sleep(150);
    expect(spawned).toHaveLength(2);
  });

  it('is never restarted while it still sends: a picture on air outweighs a silent /healthz', async () => {
    const { obs, spawned, state } = hung();
    let sending = true;
    obs.setSendingCheck(() => sending);
    obs.start();
    await running(obs);
    state.answers = false;
    await sleep(300);
    expect(spawned).toHaveLength(1);
    expect(obs.status()).toMatchObject({ state: 'running', health: null, restarts: 0 });
    sending = false; // its inputs went offline: nothing left to lose
    await waitFor(() => spawned.length === 2, 2000, 'the restart');
  });

  it('answering again in time is not a hang; nor is silence when Relay cannot tell whether it sends', async () => {
    const { obs, spawned, state } = hung();
    obs.start();
    await running(obs);
    state.answers = false;
    await sleep(300); // no check set (tests, tools): left alone
    expect(spawned).toHaveLength(1);

    obs.setSendingCheck(() => {
      throw new Error('unknown');
    });
    await sleep(150); // the check failed: treated as sending
    expect(spawned).toHaveLength(1);

    state.answers = true;
    await sleep(60);
    obs.setSendingCheck(() => false);
    state.answers = false;
    await sleep(45);
    state.answers = true; // back before the 90 ms were over: the count starts again
    await sleep(45);
    state.answers = false;
    await sleep(45);
    state.answers = true;
    await sleep(100);
    expect(spawned).toHaveLength(1);
    expect(obs.status().restarts).toBe(0);
  });

  it('a frozen process that ignores SIGTERM is killed after 3 s, not the 30 s of a clean quit', async () => {
    const { obs, spawned, state } = hung({ stubborn: true, supervisor: { stopTimeoutMs: 30_000 } });
    obs.setSendingCheck(() => false);
    obs.start();
    await running(obs);
    state.answers = false;
    await waitFor(() => spawned[0]!.child.signals.includes('SIGTERM'), 2000, 'SIGTERM');
    const at = Date.now();
    await waitFor(() => spawned.length === 2, 6000, 'the new process');
    expect(spawned[0]!.child.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(Date.now() - at).toBeGreaterThanOrEqual(OBS_SILENT_STOP_TIMEOUT_MS - 100);
    expect(Date.now() - at).toBeLessThan(5500);
    state.answers = true;
    await running(obs);
  }, 15_000);

  it('an admin\'s stop wins over a pending restart of the hung child', async () => {
    const { obs, spawned, state } = hung();
    obs.setSendingCheck(() => false);
    obs.start();
    await running(obs);
    state.answers = false;
    await sleep(80);
    await obs.stopNow();
    await sleep(250);
    expect(spawned).toHaveLength(1);
    expect(obs.status()).toMatchObject({ state: 'stopped', problem: OBS_HELD_PROBLEM });
  });
});

describe('the restart count: an admin\'s restarts count, crashes apart', () => {
  it('Restart pressed once reads 1 restart and 0 crashes; a crash adds to both; stop and start add nothing', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' } });
    obs.start();
    await running(obs);
    expect(obs.status()).toMatchObject({ restarts: 0, crashes: 0 });

    await obs.restart();
    await running(obs);
    expect(spawned).toHaveLength(2);
    expect(obs.status()).toMatchObject({ restarts: 1, crashes: 0 });
    expect(obs.apiStatus()).toMatchObject({ restarts: 1, crashes: 0 });

    spawned[1]!.child.exit(1); // a crash: Relay restarts it by itself
    await waitFor(() => spawned.length === 3 && obs.status().state === 'running', 5000, 'the restart after the crash');
    expect(obs.status()).toMatchObject({ restarts: 2, crashes: 1 });

    await obs.stopNow(); // held stopped: no new process
    expect(obs.status()).toMatchObject({ state: 'stopped', restarts: 2, crashes: 1 });
    await obs.startNow(); // a start, not a restart
    await running(obs);
    expect(obs.status()).toMatchObject({ restarts: 2, crashes: 1 });

    await obs.restart(); // and it keeps counting across those
    await running(obs);
    expect(obs.status()).toMatchObject({ restarts: 3, crashes: 1 });
  });

  it('a crash while it is being stopped is a crash, whoever asked for the stop; a clean stop and Relay\'s own kill are not', async () => {
    expect(isCrashExit({ code: null, signal: 'SIGSEGV' })).toBe(true);
    expect(isCrashExit({ code: 139, signal: null })).toBe(true); // a launcher passing SIGSEGV on
    expect(isCrashExit({ code: 134, signal: null })).toBe(true);
    // The launcher's own codes (ctd-obs #104): 128 + signal, and 137 for a CTD OBS it had to kill because it hung while stopping.
    for (const code of [139, 134, 135, 132, 136, 133, 137]) expect(isCrashExit({ code, signal: null }), String(code)).toBe(true);
    // Not crashes: a clean stop, SIGTERM, Relay's own SIGKILL (the signal, no code), a configuration error, the web server or Xvfb stopping.
    for (const exit of [{ code: 0, signal: null }, { code: 143, signal: null }, { code: null, signal: 'SIGTERM' }, { code: null, signal: 'SIGKILL' }, { code: 78, signal: null }, { code: 1, signal: null }, null]) {
      expect(isCrashExit(exit), JSON.stringify(exit)).toBe(false);
    }

    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' }, stubborn: true });
    obs.start();
    await running(obs);
    // An admin's stop: SIGTERM arrives, and CTD OBS segfaults on its way out (its launcher says 139).
    const stopping = obs.stopNow();
    await waitFor(() => spawned[0]!.child.signals.includes('SIGTERM'), 2000, 'SIGTERM');
    spawned[0]!.child.exit(139);
    expect(await stopping).toMatchObject({ state: 'stopped', restarts: 0, crashes: 1, lastExit: { code: 139 } });
    await obs.startNow();
    await running(obs);
    expect(obs.status()).toMatchObject({ restarts: 0, crashes: 1 });

    // An admin's restart that dies of SIGABRT while stopping: one restart, and one more crash.
    const restarting = obs.restart();
    await waitFor(() => spawned[1]!.child.signals.includes('SIGTERM'), 2000, 'SIGTERM');
    spawned[1]!.child.exit(null, 'SIGABRT');
    await restarting;
    await running(obs);
    expect(obs.status()).toMatchObject({ restarts: 1, crashes: 2 });

    // A clean exit at a stop adds nothing.
    const clean = obs.restart();
    await waitFor(() => spawned[2]!.child.signals.includes('SIGTERM'), 2000, 'SIGTERM');
    spawned[2]!.child.exit(0);
    await clean;
    await running(obs);
    expect(obs.status()).toMatchObject({ restarts: 2, crashes: 2 });
  });

  it('CTD OBS crashing while it runs, started again by its own launcher, is a crash without a restart (the launcher\'s obs-exited line)', async () => {
    expect(isObsExitedCrashLine('{"event":"obs-exited","status":"139","signal":"SEGV"}')).toBe(true);
    for (const line of ['{"event":"obs-exited","status":"0"}', '{"event":"obs-exited","status":"0","signal":""}', '{"event":"obs-stop-failed","status":"134","signal":"ABRT"}', 'obs-exited SEGV', '["obs-exited"]', `{"event":"obs-exited","signal":"SEGV","pad":"${'x'.repeat(600)}"}`]) {
      expect(isObsExitedCrashLine(line), line.slice(0, 60)).toBe(false);
    }
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' } });
    obs.start();
    await running(obs);
    const out = spawned[0]!.child.stdout;
    out.write('{"event":"obs-exited","status":"139","signal":"SEGV"}\n');
    out.write('{"event":"obs-started","pid":4242}\n');
    await waitFor(() => obs.status().crashes === 1, 2000, 'the crash to be counted');
    expect(obs.status()).toMatchObject({ state: 'running', restarts: 0, crashes: 1, pid: spawned[0]!.child.pid }); // the same launcher: no restart
    spawned[0]!.child.stderr.write('{"event":"obs-exited","status":"139","signal":"SEGV"}\n'); // only its stdout speaks for it
    out.write('{"event":"obs-exited","status":"134","signal":"ABRT"}\n');
    await waitFor(() => obs.status().crashes === 2, 2000, 'the second crash');
    await sleep(50);
    expect(obs.status().crashes).toBe(2);
    expect(spawned).toHaveLength(1);
  });

  it('Restart while it is held stopped starts it and is not counted: there was no process to replace', async () => {
    const { obs } = setup({ env: { RELAY_PRO_OBS: '1' } });
    obs.start();
    await running(obs);
    await obs.stopNow();
    await obs.restart();
    await running(obs);
    expect(obs.status()).toMatchObject({ restarts: 0, crashes: 0 });
  });
});

describe('an admin\'s start, stop and restart', () => {
  it('stop holds it stopped with the switch left on; start runs it again; restart gives a new process', async () => {
    const { obs, spawned, settings } = setup();
    obs.start();
    await obs.setEnabled(true);
    await running(obs);

    const stopped = await obs.stopNow();
    expect(spawned[0]!.child.signals).toEqual(['SIGTERM']);
    expect(stopped).toMatchObject({ enabled: true, setting: true, state: 'stopped', pid: null, health: null, problem: OBS_HELD_PROBLEM });
    expect(settings.map.get(OBS_SETTINGS_KEY)).toEqual({ enabled: true }); // the hold is not saved
    await sleep(150);
    expect(spawned).toHaveLength(1); // and it is not restarted behind the admin's back

    expect((await obs.startNow()).state).toBe('starting');
    await running(obs);
    expect(spawned).toHaveLength(2);
    expect(obs.status().problem).toBeNull();
    await obs.startNow(); // already running: nothing happens
    expect(spawned).toHaveLength(2);
    expect(spawned[1]!.child.signals).toEqual([]);

    const again = await obs.restart();
    expect(spawned[1]!.child.signals).toEqual(['SIGTERM']);
    expect(again.state).toBe('starting');
    await running(obs);
    expect(spawned).toHaveLength(3);
    expect(obs.status().pid).toBe(spawned[2]!.child.pid);
  });

  it('a stop ends when the switch is switched on again, and a restart ends it too', async () => {
    const { obs, spawned } = setup();
    obs.start();
    await obs.setEnabled(true);
    await running(obs);
    await obs.stopNow();
    await obs.setEnabled(true);
    await running(obs);
    expect(spawned).toHaveLength(2);
    await obs.stopNow();
    await obs.restart();
    await running(obs);
    expect(spawned).toHaveLength(3);
  });

  it('after Relay\'s shutdown nothing starts it again', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' } });
    obs.start();
    await running(obs);
    await obs.stop();
    await obs.startNow();
    await obs.restart();
    await obs.setEnabled(true);
    await sleep(60);
    expect(spawned).toHaveLength(1);
  });
});

describe('nothing secret is shown', () => {
  it('the status, the API status, the log line and Relay\'s log never hold the password, the key or a file\'s content', async () => {
    const { log, lines } = captureLog();
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1', TUNNEL_TOKEN: 'tunnel-token-value-0001' }, log });
    obs.start();
    await running(obs);
    const child = spawned[0]!.child;
    child.stdout.write(`${JSON.stringify({ level: 'info', msg: 'obs started', component: 'obs' })}\n`);
    child.exit(1);
    await waitFor(() => spawned.length === 2 && obs.status().state === 'running', 5000, 'running again');
    await obs.stopNow();
    await obs.setEnabled(false);
    const password = obs.wsPassword()!;
    const key = fs.readFileSync(obs.config.identityFile, 'utf8').trim();
    const shown = JSON.stringify({ status: obs.status(), api: obs.apiStatus(), described: describeObs(obs), log: lines });
    expect(lines.length).toBeGreaterThan(4);
    for (const secret of [password, key, 'tunnel-token-value-0001']) expect(shown).not.toContain(secret);
    // The status has no path at all; the start-up log line has the directories, not the files' content.
    expect(JSON.stringify({ status: obs.status(), api: obs.apiStatus() })).not.toContain(dataDir);
    expect(Object.keys(obs.status()).sort()).toEqual(['crashes', 'enabled', 'forced', 'health', 'lastExit', 'pid', 'problem', 'profileId', 'restarts', 'setting', 'since', 'state', 'webPort', 'wsPort']);
    expect(Object.keys(obs.apiStatus()).sort()).toEqual(['crashes', 'enabled', 'health', 'problem', 'restarts', 'since', 'state']);
  });
});
