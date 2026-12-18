// CTD OBS supervised by Relay (obs.ts, obs-config.ts, obs-health.ts). With a stand-in child process
// (a fake ChildProcess, no program run): off unless RELAY_PRO_OBS=1 or the Settings toggle, the
// CTD_OBS_* environment, directories 0700 and secret files 0600, switched on and off at runtime,
// restarts with backoff, a configuration error stops it, shutdown stops it for good, health on the
// status. Then once with a real child (fixtures/fake-ctd-obs.mjs) and its real /healthz.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import { DEFAULT_OBS_COMMAND, ensureObsWsPassword, loadObsConfig, OBS_SETTINGS_KEY, obsChildEnv, obsCommandProblem, readObsWsPassword } from './obs-config.js';
import { fetchObsHealth, parseObsHealth, type ObsHealth } from './obs-health.js';
import { createObs, type CreateObsOptions, type Obs } from './obs.js';
import { freePort, waitFor } from './test-helpers.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-ctd-obs.mjs', import.meta.url));
const isWindows = process.platform === 'win32';
const mode = (file: string): number => fs.statSync(file).mode & 0o777;

/** A child process that does nothing: it "exits" when killed (or when the test says so). */
class FakeChild extends EventEmitter {
  static nextPid = 70_000;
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

let dataDir: string;
const made: Obs[] = [];
beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-'));
});
afterEach(async () => {
  await Promise.all(made.splice(0).map((o) => o.stop()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function setup(opts: { env?: NodeJS.ProcessEnv; health?: () => ObsHealth | null; stubborn?: boolean; exitCode?: number } & Partial<CreateObsOptions> = {}) {
  const { env: extraEnv, health: initialHealth, stubborn, exitCode, supervisor, ...rest } = opts;
  const spawned: Spawned[] = [];
  const settings = opts.settings ?? memSettings();
  let health: () => ObsHealth | null = initialHealth ?? (() => parseObsHealth({ ok: true, obs: 'running', outputs: { landscape: 'active', vertical: 'active' }, fps: 60, cpu: 10, skippedFrames: 0 }, new Date().toISOString()));
  const obs = createObs({
    config: { dataDir, logLevel: 'info' },
    log: silentLog,
    env: { PATH: '/usr/bin', HOME: '/home/relay', TUNNEL_TOKEN: 'not-for-obs', ...extraEnv },
    settings,
    healthIntervalMs: 20,
    fetchHealth: async () => health(),
    ...rest,
    supervisor: {
      // An existing file, so the "not found" check passes; spawn is a stand-in anyway.
      command: process.execPath,
      readyIntervalMs: 10,
      backoff: { initialMs: 30, maxMs: 120, resetAfterMs: 60_000 },
      stopTimeoutMs: 200,
      spawn: (command: string, args: string[], options: SpawnOptions) => {
        const child = new FakeChild(stubborn);
        spawned.push({ command, args, options, child });
        if (exitCode !== undefined) setImmediate(() => child.exit(exitCode));
        return child as unknown as ChildProcess;
      },
      ...supervisor,
    },
  });
  made.push(obs);
  return { obs, spawned, settings, setHealth: (h: () => ObsHealth | null) => (health = h) };
}

describe('CTD OBS config', () => {
  it('defaults: not forced, the image path, ports 4860 and 4455, DATA_DIR/obs and DATA_DIR/obs-config', () => {
    const c = loadObsConfig({}, { dataDir: '/data' });
    expect(c).toEqual({
      forced: false,
      problem: null,
      command: DEFAULT_OBS_COMMAND,
      webPort: 4860,
      wsPort: 4455,
      dataDir: path.join('/data', 'obs'),
      configDir: path.join('/data', 'obs-config'),
      passwordFile: path.join('/data', 'obs-config', 'ws-password'),
      identityFile: path.join('/data', 'obs-config', 'relay-identity.key'),
    });
  });

  it('RELAY_PRO_OBS=1 forces it on; RELAY_PRO_OBS_CMD and the ports are read; bad values are a problem, never a throw', () => {
    for (const v of ['1', 'on', 'TRUE', 'yes']) expect(loadObsConfig({ RELAY_PRO_OBS: v }, { dataDir: '/d' }).forced).toBe(true);
    for (const v of ['', '0', 'off', 'no']) expect(loadObsConfig({ RELAY_PRO_OBS: v }, { dataDir: '/d' })).toMatchObject({ forced: false, problem: null });
    expect(loadObsConfig({ RELAY_PRO_OBS_CMD: ' /usr/local/bin/obs-x ', RELAY_PRO_OBS_WEB_PORT: '5000', RELAY_PRO_OBS_WS_PORT: '5001' }, { dataDir: '/d' })).toMatchObject({ command: '/usr/local/bin/obs-x', webPort: 5000, wsPort: 5001 });
    expect(loadObsConfig({ RELAY_PRO_OBS: 'maybe' }, { dataDir: '/d' }).problem).toMatch(/RELAY_PRO_OBS must be 1 or 0/);
    expect(loadObsConfig({ RELAY_PRO_OBS_WEB_PORT: '99999' }, { dataDir: '/d' })).toMatchObject({ webPort: 4860, problem: expect.stringMatching(/RELAY_PRO_OBS_WEB_PORT/) });
    expect(loadObsConfig({ RELAY_PRO_OBS_WS_PORT: '4860' }, { dataDir: '/d' }).problem).toMatch(/must differ/);
  });

  it('a command path that is not there is a problem; a bare name is left to PATH', () => {
    expect(obsCommandProblem(path.join(dataDir, 'nope'))).toMatch(/The video engine was not found at .*RELAY_PRO_OBS_CMD/);
    expect(obsCommandProblem(process.execPath)).toBeNull();
    expect(obsCommandProblem('ctd-obs-server')).toBeNull();
  });

  it('the child environment: the contract variables last, the operator\'s CTD_OBS_* and extras, never Relay\'s own secrets', () => {
    const c = loadObsConfig({}, { dataDir: '/data' });
    const env = obsChildEnv(c, { logLevel: 'debug' }, { PATH: '/bin', TUNNEL_TOKEN: 'secret', SKP_HOSTS: 'x', CTD_OBS_THEME: 'dark', CTD_OBS_WEB_PORT: '80', CTD_OBS_SUPERVISED: '0' }, [() => ({ CTD_OBS_FEED_LANDSCAPE: 'srt://127.0.0.1:8890', CTD_OBS_WS_PORT: '1' })]);
    expect(env).toEqual({
      PATH: '/bin',
      CTD_OBS_LOG_LEVEL: 'debug',
      CTD_OBS_THEME: 'dark',
      CTD_OBS_FEED_LANDSCAPE: 'srt://127.0.0.1:8890',
      CTD_OBS_SUPERVISED: '1',
      CTD_OBS_DATA_DIR: path.join('/data', 'obs'),
      CTD_OBS_WEB_PORT: '4860',
      CTD_OBS_WEB_BASE_PATH: '/obs',
      CTD_OBS_WS_PORT: '4455',
      CTD_OBS_WS_PASSWORD_FILE: path.join('/data', 'obs-config', 'ws-password'),
      CTD_OBS_IDENTITY_FILE: path.join('/data', 'obs-config', 'relay-identity.key'),
    });
  });

  it('the obs-websocket password: made once (0600), kept, replaced when the file holds something else', () => {
    const file = path.join(dataDir, 'cfg', 'ws-password');
    expect(readObsWsPassword(file)).toBeNull();
    const pw = ensureObsWsPassword(file);
    expect(pw).toMatch(/^[A-Za-z0-9_-]{43}$/);
    if (!isWindows) expect(mode(file)).toBe(0o600);
    expect(ensureObsWsPassword(file)).toBe(pw);
    expect(readObsWsPassword(file)).toBe(pw);
    fs.writeFileSync(file, 'short\n');
    expect(ensureObsWsPassword(file)).not.toBe(pw);
  });
});

describe('CTD OBS health', () => {
  it('keeps only the contract\'s fields, type-checked', () => {
    expect(parseObsHealth({ ok: true, obs: 'crashed', outputs: { landscape: 'active', vertical: true }, fps: 59.9, cpu: 30, skippedFrames: 7, secret: 'x' }, 'T')).toEqual({
      ok: true,
      obs: 'crashed',
      outputs: { landscape: 'active', vertical: true },
      fps: 59.9,
      cpu: 30,
      skippedFrames: 7,
      at: 'T',
    });
    expect(parseObsHealth({ ok: 'yes', obs: 'exploded', outputs: { landscape: { x: 1 }, vertical: 'a b <script>' }, fps: 'NaN', cpu: Infinity }, 'T')).toEqual({
      ok: false,
      obs: 'unknown',
      outputs: { landscape: null, vertical: null },
      fps: null,
      cpu: null,
      skippedFrames: null,
      at: 'T',
    });
    expect(parseObsHealth(null, 'T')).toMatchObject({ ok: false, obs: 'unknown' });
  });

  it('nothing listening: null, no throw', async () => {
    expect(await fetchObsHealth(await freePort(), { timeoutMs: 500 })).toBeNull();
  });
});

describe('CTD OBS supervisor', () => {
  it('is off unless RELAY_PRO_OBS=1 or the toggle: start() runs nothing', async () => {
    const { obs, spawned } = setup();
    obs.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(spawned).toHaveLength(0);
    expect(obs.status()).toMatchObject({ enabled: false, forced: false, setting: false, state: 'disabled', pid: null, problem: null, health: null });
    expect(obs.apiStatus()).toEqual({ enabled: false, state: 'disabled', since: expect.any(String), restarts: 0, crashes: 0, problem: null, health: null });
  });

  it('RELAY_PRO_OBS=1 runs it: the command, the CTD_OBS_* environment, directories 0700, secret files 0600, then running with health', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1', CTD_OBS_WEB_PORT: '1' } });
    obs.start();
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    expect(spawned).toHaveLength(1);
    const [{ command, args, options }] = spawned as [Spawned];
    expect(command).toBe(process.execPath);
    expect(args).toEqual([]);
    expect(options.stdio).toEqual(['ignore', 'pipe', 'pipe']);
    const env = options.env!;
    expect(env).toMatchObject({
      CTD_OBS_SUPERVISED: '1',
      CTD_OBS_DATA_DIR: path.join(dataDir, 'obs'),
      CTD_OBS_WEB_PORT: '4860',
      CTD_OBS_WEB_BASE_PATH: '/obs',
      CTD_OBS_WS_PORT: '4455',
      CTD_OBS_WS_PASSWORD_FILE: path.join(dataDir, 'obs-config', 'ws-password'),
      CTD_OBS_IDENTITY_FILE: path.join(dataDir, 'obs-config', 'relay-identity.key'),
    });
    expect(env.TUNNEL_TOKEN).toBeUndefined();
    expect(fs.existsSync(env.CTD_OBS_WS_PASSWORD_FILE!)).toBe(true);
    expect(fs.readFileSync(env.CTD_OBS_IDENTITY_FILE!, 'utf8').trim()).toMatch(/^[0-9a-f]{64}$/);
    if (!isWindows) {
      expect(mode(path.join(dataDir, 'obs'))).toBe(0o700);
      expect(mode(path.join(dataDir, 'obs-config'))).toBe(0o700);
      expect(mode(env.CTD_OBS_WS_PASSWORD_FILE!)).toBe(0o600);
      expect(mode(env.CTD_OBS_IDENTITY_FILE!)).toBe(0o600);
    }
    expect(obs.wsPassword()).toBe(fs.readFileSync(env.CTD_OBS_WS_PASSWORD_FILE!, 'utf8').trim());
    expect(obs.status()).toMatchObject({ enabled: true, forced: true, state: 'running', pid: spawned[0]!.child.pid, webPort: 4860, wsPort: 4455, problem: null });
    expect(obs.status().health).toMatchObject({ ok: true, obs: 'running', outputs: { landscape: 'active', vertical: 'active' }, fps: 60, cpu: 10, skippedFrames: 0 });
    expect(obs.apiStatus()).toMatchObject({ enabled: true, state: 'running', health: { obs: 'running' } });
    expect(obs.apiStatus()).not.toHaveProperty('pid');
  });

  it('the Settings toggle: saved, started at once, stopped at once (SIGTERM); off again shows disabled', async () => {
    const { obs, spawned, settings } = setup();
    obs.start();
    const on = await obs.setEnabled(true);
    expect((settings as ReturnType<typeof memSettings>).map.get(OBS_SETTINGS_KEY)).toEqual({ enabled: true });
    expect(on).toMatchObject({ enabled: true, setting: true, forced: false, state: 'starting' });
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    const child = spawned[0]!.child;

    const off = await obs.setEnabled(false);
    expect(child.signals).toEqual(['SIGTERM']);
    expect(off).toMatchObject({ enabled: false, setting: false, state: 'disabled', pid: null, health: null, lastExit: { signal: 'SIGTERM' } });
    expect((settings as ReturnType<typeof memSettings>).map.get(OBS_SETTINGS_KEY)).toEqual({ enabled: false });

    await obs.setEnabled(true);
    await waitFor(() => obs.status().state === 'running', 5000, 'running again');
    expect(spawned).toHaveLength(2);
  });

  it('a saved toggle is honoured at start (persisted across Relay restarts)', async () => {
    const settings = memSettings();
    settings.set(OBS_SETTINGS_KEY, { enabled: true });
    const { obs, spawned } = setup({ settings });
    expect(spawned).toHaveLength(0); // nothing before Relay listens
    obs.start();
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    expect(obs.status()).toMatchObject({ setting: true, enabled: true });
  });

  it('RELAY_PRO_OBS=1 keeps it on when the toggle is switched off', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' } });
    obs.start();
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    const s = await obs.setEnabled(false);
    expect(s).toMatchObject({ enabled: true, forced: true, setting: false, state: 'running' });
    expect(spawned[0]!.child.signals).toEqual([]);
  });

  it('a crash restarts it with backoff; restarts count; no health while it is down', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' } });
    obs.start();
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    spawned[0]!.child.exit(139, null);
    await waitFor(() => obs.status().state === 'restarting', 2000, 'restarting');
    expect(obs.status()).toMatchObject({ health: null, lastExit: { code: 139 } });
    await waitFor(() => spawned.length === 2 && obs.status().state === 'running', 5000, 'running again');
    expect(obs.status().restarts).toBe(1);
    expect(obs.status().health).toMatchObject({ obs: 'running' });
  });

  it('starting until /healthz answers; health that later fails is cleared, a new read comes back', async () => {
    const { obs, setHealth } = setup({ env: { RELAY_PRO_OBS: '1' }, health: () => null });
    obs.start();
    await new Promise((r) => setTimeout(r, 80));
    expect(obs.status()).toMatchObject({ state: 'starting', health: null });
    setHealth(() => parseObsHealth({ ok: true, obs: 'starting', outputs: {} }, 'T'));
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    expect(obs.status().health).toMatchObject({ obs: 'starting', outputs: { landscape: null, vertical: null } });
    setHealth(() => parseObsHealth({ ok: false, obs: 'crashed', outputs: { landscape: 'inactive', vertical: 'inactive' } }, 'T'));
    await waitFor(() => obs.status().health?.obs === 'crashed', 2000, 'crashed health');
    setHealth(() => null);
    await waitFor(() => obs.status().health === null, 2000, 'health cleared');
    expect(obs.status().state).toBe('running'); // the process itself is still there
  });

  it('a configuration error (exit 78) stops it with a reason; switching off and on tries again', async () => {
    const { obs, spawned } = setup({ exitCode: 78 });
    obs.start();
    await obs.setEnabled(true);
    await waitFor(() => obs.status().state === 'stopped', 2000, 'stopped');
    expect(obs.status().problem).toMatch(/configuration error \(exit code 78\).*fix it on the container/);
    await new Promise((r) => setTimeout(r, 100));
    expect(spawned).toHaveLength(1);
    await obs.setEnabled(false);
    await obs.setEnabled(true);
    await waitFor(() => spawned.length === 2, 2000, 'second try');
  });

  it('the program missing: stopped with the reason, nothing spawned, Relay goes on', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' }, supervisor: { command: path.join(dataDir, 'missing', 'ctd-obs-server') } });
    obs.start();
    await waitFor(() => obs.status().state === 'stopped', 2000, 'stopped');
    expect(spawned).toHaveLength(0);
    expect(obs.status()).toMatchObject({ enabled: true, problem: expect.stringMatching(/The video engine was not found/) });
  });

  it('a bad RELAY_PRO_OBS_* value: on but stopped with the reason', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1', RELAY_PRO_OBS_WEB_PORT: 'x' } });
    obs.start();
    await waitFor(() => obs.status().state === 'stopped', 2000, 'stopped');
    expect(spawned).toHaveLength(0);
    expect(obs.status().problem).toMatch(/RELAY_PRO_OBS_WEB_PORT/);
  });

  it('shutdown stops it (SIGKILL when SIGTERM is ignored) and it stays stopped', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' }, stubborn: true });
    obs.start();
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    await obs.stop();
    expect(spawned[0]!.child.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(obs.status()).toMatchObject({ state: 'disabled', pid: null });
    await obs.setEnabled(true);
    obs.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(spawned).toHaveLength(1);
  });

  it('extra child environment (R3, R4) is read at every start', async () => {
    const { obs, spawned } = setup({ env: { RELAY_PRO_OBS: '1' } });
    let n = 0;
    obs.addChildEnv(() => ({ CTD_OBS_FEED_LANDSCAPE: `srt://127.0.0.1:8890?n=${++n}` }));
    obs.start();
    await waitFor(() => obs.status().state === 'running', 5000, 'running');
    spawned[0]!.child.exit(1);
    await waitFor(() => spawned.length === 2, 5000, 'restart');
    expect(spawned.map((s) => s.options.env!.CTD_OBS_FEED_LANDSCAPE)).toEqual(['srt://127.0.0.1:8890?n=1', 'srt://127.0.0.1:8890?n=2']);
  });
});

describe('CTD OBS supervisor with a real child', () => {
  it('runs the stand-in, reads its /healthz into the status, and stops it on shutdown', async () => {
    const webPort = await freePort();
    const obs = createObs({
      config: { dataDir, logLevel: 'info' },
      log: silentLog,
      env: { PATH: process.env.PATH, RELAY_PRO_OBS_WEB_PORT: String(webPort) },
      settings: memSettings(),
      healthIntervalMs: 50,
      supervisor: { command: process.execPath, args: [FAKE], readyIntervalMs: 20 },
    });
    made.push(obs);
    obs.start();
    await obs.setEnabled(true);
    await waitFor(() => obs.status().state === 'running', 10_000, 'running');
    expect(obs.status().health).toMatchObject({ ok: true, obs: 'running', outputs: { landscape: 'active', vertical: false }, fps: 60, cpu: 12.5, skippedFrames: 3 });
    expect(obs.status().health).not.toHaveProperty('extra');
    const { pid } = obs.status();
    await obs.stop();
    expect(obs.status().lastExit).toMatchObject({ code: 0 });
    expect(() => process.kill(pid!, 0)).toThrow();
  });
});
