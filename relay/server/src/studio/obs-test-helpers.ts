// R1's own CTD OBS service (createObs, obs.ts) for the /obs/ proxy's tests and the local OBS link's
// (api/obs-local.test.ts), with no program run: its supervisor "spawns" a child that does nothing,
// and the web port (and for the local link the obs-websocket port) is wherever the test's stand-in
// listens. Everything the proxy reads is R1's, as in production: the web port
// (obs.config.webPort), the state (obs.status()) and the identity key the supervisor writes to
// DATA_DIR/obs-config/relay-identity.key before the child's start (obs.identity). There is no
// second implementation of any of it here.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import type { User } from '../../../shared/types.js';
import type { SettingsRepo } from '../services.js';
import { silentLog } from '../api/test-helpers.js';
import { parseObsHealth } from './obs-health.js';
import { createObs, type Obs } from './obs.js';
import { waitFor } from './test-helpers.js';

/** A child process that does nothing: it "exits" when killed, or when the test says so. */
class IdleChild extends EventEmitter {
  static nextPid = 70_000;
  pid: number | undefined = IdleChild.nextPid++;
  stdout = new PassThrough();
  stderr = new PassThrough();
  exited = false;
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    setImmediate(() => this.exit(null, signal));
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

export interface TestObsOptions {
  /** Relay's DATA_DIR: the supervisor makes obs/ and obs-config/ in it. */
  dataDir: string;
  /** Where the test's CTD OBS Web listens (RELAY_PRO_OBS_WEB_PORT). */
  webPort: number;
  /** Where the test's obs-websocket listens (RELAY_PRO_OBS_WS_PORT). Default: R1's own default. */
  wsPort?: number;
  /**
   * Where the Settings toggle is saved. Given: RELAY_PRO_OBS is not set, so the toggle decides and
   * `obs.setEnabled(false)` switches it off (with `on` it is switched on through the toggle).
   */
  settings?: Pick<SettingsRepo, 'get' | 'set'>;
  users: () => readonly Pick<User, 'id' | 'role' | 'createdAt'>[];
  /** false: switched off (no RELAY_PRO_OBS, no Settings toggle). Default: on, and running when this resolves. */
  on?: boolean;
  /** How long the supervisor waits before it starts the child again after `crash()` (default: a minute, so it stays `restarting`). */
  restartMs?: number;
}

export interface TestObs {
  obs: Obs;
  /** DATA_DIR/obs-config/relay-identity.key: R1's path, written by its supervisor. */
  identityFile: string;
  /** The key CTD OBS Web checks the identity header with, read from that file. */
  secret(): Buffer;
  /** The child process exits by itself: the supervisor's state becomes `restarting`. */
  crash(): Promise<void>;
}

/** R1's CTD OBS service over a child that does nothing, started as main() starts it. Stop it with `obs.stop()`. */
export async function startTestObs(opts: TestObsOptions): Promise<TestObs> {
  const children: IdleChild[] = [];
  const restartMs = opts.restartMs ?? 60_000;
  const obs = createObs({
    config: { dataDir: opts.dataDir, logLevel: 'info' },
    log: silentLog,
    env: {
      PATH: process.env.PATH,
      RELAY_PRO_OBS_WEB_PORT: String(opts.webPort),
      ...(opts.wsPort !== undefined ? { RELAY_PRO_OBS_WS_PORT: String(opts.wsPort) } : {}),
      ...(opts.on === false || opts.settings ? {} : { RELAY_PRO_OBS: '1' }),
    },
    ...(opts.settings ? { settings: opts.settings } : {}),
    users: opts.users,
    healthIntervalMs: 50,
    fetchHealth: async () => parseObsHealth({ ok: true, obs: 'running', outputs: { landscape: 'live', vertical: 'live' }, fps: 30, cpu: 3, skippedFrames: 0 }, new Date().toISOString()),
    supervisor: {
      command: process.execPath, // an existing file, so the "not found" check passes; nothing is run
      stopTimeoutMs: 200,
      readyIntervalMs: 10,
      backoff: { initialMs: restartMs, maxMs: restartMs, resetAfterMs: 60_000 },
      spawn: () => {
        const child = new IdleChild();
        children.push(child);
        return child as unknown as ChildProcess;
      },
    },
  });
  obs.start();
  if (opts.settings && opts.on !== false) await obs.setEnabled(true);
  if (opts.on !== false) await waitFor(() => obs.status().state === 'running', 5000, 'CTD OBS to run');
  const identityFile = obs.config.identityFile;
  return {
    obs,
    identityFile,
    secret: () => Buffer.from(fs.readFileSync(identityFile, 'utf8').trim(), 'hex'),
    async crash() {
      children.at(-1)?.exit(1);
      await waitFor(() => obs.status().state === 'restarting', 5000, 'CTD OBS to be restarting');
    },
  };
}
