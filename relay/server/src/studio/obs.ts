// Relay Pro Max: CTD OBS, headless, as a child process Relay supervises beside the Studio
// (docs/relay-pro/OBS.md). Off unless RELAY_PRO_OBS=1 or the Settings toggle (settings key
// 'relayPro.obs') is on; switched on and off at runtime without restarting Relay. The same
// supervisor as Overlay's (supervisor.ts): restarts with backoff, SIGTERM then SIGKILL on shutdown.
// While it runs, its GET /healthz is read every few seconds into Relay's status (GET
// /api/system/obs, GET /api/v1/status → obs, /healthz → obs).
//
// Nothing here is on the streaming path: CTD OBS failing, missing or switched off is a state on
// the status; restreams never wait on it and never stop for it.
//
// Other lanes hook in here: R2's /obs/ proxy takes `identity` and `config.webPort`; R3's local
// link takes `wsPassword()` and `config.wsPort`; R4's media loopback adds the child's feed and
// return addresses with `addChildEnv()`.

import type { Logger } from 'pino';
import { DEFAULT_PROFILE_ID, type User } from '../../../shared/types.js';
import type { AppConfig } from '../config.js';
import type { SettingsRepo } from '../services.js';
import { createStudioIdentity, type StudioIdentity } from './identity.js';
import { ensureObsWsPassword, loadObsConfig, OBS_SETTINGS_KEY, obsChildEnv, obsCommandProblem, prepareObsDirs, readObsWsPassword, type ObsChildEnv, type ObsConfig } from './obs-config.js';
import { fetchObsHealth, type ObsHealth } from './obs-health.js';
import { createStudioSupervisor, type StudioExit, type StudioState, type StudioSupervisor, type StudioSupervisorOptions } from './supervisor.js';

export { OBS_PREFIX, OBS_SETTINGS_KEY, type ObsChildEnv, type ObsConfig } from './obs-config.js';
export type { ObsHealth } from './obs-health.js';

export const OBS_NAME = 'CTD OBS';
/** How often a running CTD OBS's /healthz is read. */
export const OBS_HEALTH_INTERVAL_MS = 5000;

export interface ObsStatus {
  /** Whether Relay runs it: RELAY_PRO_OBS=1, or the Settings toggle. */
  enabled: boolean;
  /** RELAY_PRO_OBS=1: on whatever the toggle says. */
  forced: boolean;
  /** The Settings toggle as saved. */
  setting: boolean;
  state: StudioState;
  pid: number | null;
  webPort: number;
  wsPort: number;
  /** Restarts since Relay started (not counting a start after it was switched on). */
  restarts: number;
  lastExit: StudioExit | null;
  /** Why it isn't running when it should (bad setting, program missing, configuration error); null otherwise. */
  problem: string | null;
  since: string;
  /** The last /healthz read while it runs; null when it isn't running or didn't answer. */
  health: ObsHealth | null;
  /** The profile whose landscape and vertical inputs CTD OBS sends to (CTD_OBS_RELAY_PROFILE, else the default profile). */
  profileId: string;
}

/** The `obs` block of GET /api/v1/status (additive): what an app needs, no pid or ports. */
export interface ApiObsStatus {
  enabled: boolean;
  state: StudioState;
  since: string;
  restarts: number;
  problem: string | null;
  health: ObsHealth | null;
}

export interface Obs {
  readonly config: ObsConfig;
  /** The signed identity header R2's /obs/ proxy adds (the same scheme as the Studio's: identity.ts). */
  readonly identity: StudioIdentity;
  /** Once Relay listens: runs CTD OBS if it is on. */
  start(): void;
  /** Relay's shutdown: stops CTD OBS (and keeps it stopped); resolves once it has exited. */
  stop(): Promise<void>;
  /** The Settings toggle: saved, then applied (started or stopped); resolves with the new status. */
  setEnabled(enabled: boolean): Promise<ObsStatus>;
  /** Stop and start it again (only while it is on; otherwise nothing happens); resolves with the new status. */
  restart(): Promise<ObsStatus>;
  status(): ObsStatus;
  apiStatus(): ApiObsStatus;
  /** More environment for the child from its next start on. */
  addChildEnv(more: ObsChildEnv): void;
  /** The obs-websocket password (R3's local link), or null before CTD OBS first started. */
  wsPassword(): string | null;
}

export interface CreateObsOptions {
  config: Pick<AppConfig, 'dataDir' | 'logLevel'>;
  log: Logger | StudioSupervisorOptions['log'];
  env?: NodeJS.ProcessEnv;
  /** Where the Settings toggle is saved (none: it is off unless RELAY_PRO_OBS=1). */
  settings?: Pick<SettingsRepo, 'get' | 'set'>;
  /** Relay's users, for the identity header's owner (the earliest admin). */
  users?: () => readonly Pick<User, 'id' | 'role' | 'createdAt'>[];
  childEnv?: ObsChildEnv[];
  healthIntervalMs?: number;
  /** Tests: the health read (default fetchObsHealth on the web port). */
  fetchHealth?: () => Promise<ObsHealth | null>;
  now?: () => number;
  /** Tests: supervisor options (timings, the command, a stand-in spawn). */
  supervisor?: Partial<StudioSupervisorOptions>;
}

interface ObsSetting {
  enabled: boolean;
}

export function createObs(opts: CreateObsOptions): Obs {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const log = opts.log;
  const config = loadObsConfig(env, opts.config);
  const profileId = env.CTD_OBS_RELAY_PROFILE?.trim() || DEFAULT_PROFILE_ID;
  const childEnv: ObsChildEnv[] = [...(opts.childEnv ?? [])];
  const identity = createStudioIdentity({ file: config.identityFile, users: opts.users ?? (() => []), now: opts.now });
  const command = opts.supervisor?.command ?? config.command;
  const healthIntervalMs = opts.healthIntervalMs ?? OBS_HEALTH_INTERVAL_MS;
  const fetchHealth = opts.fetchHealth ?? (() => fetchObsHealth(config.webPort, { now }));

  const readSetting = (): boolean => {
    try {
      const s = opts.settings?.get<Partial<ObsSetting> | null>(OBS_SETTINGS_KEY, null);
      return s?.enabled === true;
    } catch {
      return false;
    }
  };

  let sup: StudioSupervisor | null = null;
  let started = false; // Relay listens (start() was called) and hasn't shut down
  let shutDown = false;
  let offProblem: string | null = null; // why it is off when it should be on
  let since = new Date(now()).toISOString();
  let restartsBefore = 0;
  let lastExit: StudioExit | null = null;
  let health: ObsHealth | null = null;
  let healthTimer: NodeJS.Timeout | null = null;
  let applying: Promise<void> = Promise.resolve();

  const wanted = (): boolean => started && !shutDown && (config.forced || readSetting());

  const stopHealth = (): void => {
    if (healthTimer) clearInterval(healthTimer);
    healthTimer = null;
    health = null;
  };

  const readHealth = async (): Promise<ObsHealth | null> => {
    let h: ObsHealth | null = null;
    try {
      h = await fetchHealth();
    } catch {
      h = null;
    }
    // Only kept while a run is current: a read that comes back after a stop is dropped.
    if (sup && ['starting', 'running'].includes(sup.status().state)) health = h;
    return h;
  };

  const startHealth = (): void => {
    if (healthTimer) return;
    healthTimer = setInterval(() => {
      const state = sup?.status().state;
      if (state === 'running') void readHealth();
      else if (state !== 'starting') health = null; // restarting, stopped: nothing to show
    }, healthIntervalMs);
    healthTimer.unref();
  };

  const launch = (): void => {
    offProblem = config.problem ?? obsCommandProblem(command);
    if (offProblem) {
      log.warn({ problem: offProblem }, `${OBS_NAME} is off`);
      since = new Date(now()).toISOString();
      return;
    }
    sup = createStudioSupervisor({
      name: OBS_NAME,
      configProblem: 'configuration error (see the log); fix the CTD_OBS_* settings and switch CTD OBS off and on',
      enabled: true,
      command: config.command,
      args: [],
      env: () => obsChildEnv(config, opts.config, env, childEnv),
      port: config.webPort,
      log,
      prepare: () => {
        prepareObsDirs(config);
        ensureObsWsPassword(config.passwordFile);
        identity.ensure();
      },
      // Up once /healthz answers 200 (OBS itself may still be starting: its health says so).
      ready: async () => (await readHealth()) !== null,
      now,
      ...opts.supervisor,
    });
    sup.start();
    startHealth();
  };

  const halt = async (): Promise<void> => {
    const s = sup;
    if (!s) return;
    stopHealth();
    await s.stop();
    const st = s.status();
    restartsBefore += st.restarts;
    lastExit = st.lastExit;
    sup = null;
    since = new Date(now()).toISOString();
  };

  /** Bring the child in line with what is wanted; calls run one after another. */
  const apply = (): Promise<void> => {
    applying = applying
      .then(async () => {
        if (wanted()) {
          if (!sup) launch();
        } else {
          offProblem = null;
          await halt();
        }
      })
      .catch((err: unknown) => log.error({ error: err instanceof Error ? err.message : String(err) }, `${OBS_NAME}: switching failed`));
    return applying;
  };

  const status = (): ObsStatus => {
    const setting = readSetting();
    const enabled = config.forced || setting;
    const base = { enabled, forced: config.forced, setting, webPort: config.webPort, wsPort: config.wsPort, profileId };
    if (sup) {
      const s = sup.status();
      return { ...base, state: s.state, pid: s.pid, restarts: restartsBefore + s.restarts, lastExit: s.lastExit, problem: s.problem, since: s.since, health: s.state === 'running' || s.state === 'starting' ? health : null };
    }
    // Not running: switched off (disabled), or on but unable to start (stopped, with the reason).
    const problem = enabled ? (offProblem ?? config.problem) : null;
    return { ...base, state: enabled && problem ? 'stopped' : 'disabled', pid: null, restarts: restartsBefore, lastExit, problem, since, health: null };
  };

  return {
    config,
    identity,
    start() {
      if (started || shutDown) return;
      started = true;
      if (!wanted()) log.info(config.problem ? { problem: config.problem } : {}, `${OBS_NAME} is off (RELAY_PRO_OBS=1 or the Settings toggle turns it on)`);
      void apply();
    },
    async stop() {
      shutDown = true;
      await apply();
    },
    async setEnabled(enabled) {
      opts.settings?.set(OBS_SETTINGS_KEY, { enabled } satisfies ObsSetting);
      log.info({ enabled, forced: config.forced }, `${OBS_NAME} switched ${enabled ? 'on' : 'off'} in Settings${!enabled && config.forced ? ' (RELAY_PRO_OBS=1 keeps it on)' : ''}`);
      await apply();
      return status();
    },
    async restart() {
      applying = applying
        .then(async () => {
          if (!wanted()) return;
          await halt();
          restartsBefore += 1; // an admin's restart counts as one
          if (wanted()) launch();
        })
        .catch((err: unknown) => log.error({ error: err instanceof Error ? err.message : String(err) }, `${OBS_NAME}: restart failed`));
      await applying;
      log.info({}, `${OBS_NAME} restarted from Settings`);
      return status();
    },
    status,
    apiStatus() {
      const s = status();
      return { enabled: s.enabled, state: s.state, since: s.since, restarts: s.restarts, problem: s.problem, health: s.health };
    },
    addChildEnv(more) {
      childEnv.push(more);
    },
    wsPassword: () => readObsWsPassword(config.passwordFile),
  };
}

const bound = new WeakMap<object, Obs>();

export function bindObs(services: object, obs: Obs): void {
  bound.set(services, obs);
}

/** CTD OBS of these services, or null when none is bound (tests, tools). */
export function obsOf(services: object): Obs | null {
  return bound.get(services) ?? null;
}

/** Where CTD OBS is and whether it is on, for a log line (no secrets: file paths only). */
export function describeObs(obs: Obs): Record<string, unknown> {
  const c = obs.config;
  return { forced: c.forced, command: c.command, webPort: c.webPort, wsPort: c.wsPort, dataDir: c.dataDir, configDir: c.configDir };
}
