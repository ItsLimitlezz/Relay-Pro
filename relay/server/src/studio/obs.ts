// Relay Max: CTD OBS, headless, as a child process Relay supervises beside the Studio
// (docs/relay-pro/OBS.md). Off unless RELAY_PRO_OBS=1 or the Settings toggle (settings key
// 'relayPro.obs') is on; switched on and off at runtime without restarting Relay. The same
// supervisor as Overlay's (supervisor.ts): restarts with backoff, SIGTERM then SIGKILL (after 30 s
// for this child) on shutdown, and its output read within limits (OBS_OUTPUT_LIMITS).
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
import type { RecordTrouble, VerticalFromLandscape } from '../../../shared/server-obs.js';
import { DEFAULT_PROFILE_ID, type User } from '../../../shared/types.js';
import type { AppConfig } from '../config.js';
import type { SettingsRepo } from '../services.js';
import { createObsIdentity, type StudioIdentity } from './identity.js';
import { ensureObsWsPassword, loadObsConfig, OBS_SETTINGS_KEY, obsChildEnv, obsCommandProblem, prepareObsDirs, readObsWsPassword, type ObsChildEnv, type ObsConfig } from './obs-config.js';
import { probeObsHealth, type ObsHealth, type ObsHealthProbe } from './obs-health.js';
import { createStudioSupervisor, type ChildOutputLimits, type StudioExit, type StudioState, type StudioSupervisor, type StudioSupervisorOptions } from './supervisor.js';
import { VIDEO, VIDEO_CAP } from '../../../shared/words.js';

export { DEFAULT_OBS_COMMAND, OBS_FIXED_ENV, OBS_PREFIX, OBS_SETTINGS_KEY, OBS_WS_PASSWORD_FILE, type ObsChildEnv, type ObsChildEnvVars, type ObsConfig, type ObsEnvName, type ObsRelayLinkEnv } from './obs-config.js';
export type { ObsEngineState, ObsHealth, ObsHealthProbe, ObsOutputHealth } from './obs-health.js';

export const OBS_NAME = 'CTD OBS';
/** The status' `problem` after CTD OBS exited with code 78: it is not restarted until an admin restarts it. */
export const OBS_CONFIG_PROBLEM = `${VIDEO_CAP} stopped with a configuration error (exit code 78) and is not restarted. The server log says which setting; fix it on the container, then restart ${VIDEO}`;
/** The status' `problem` while an admin's stop holds. */
export const OBS_HELD_PROBLEM = `stopped by an administrator; start ${VIDEO} to run it again`;
/** When /healthz is read again after lookSoon(): every half second at first, then every second (ms from the call). */
export const OBS_LOOK_SOON_MS: readonly number[] = [250, 750, 1250, 1750, 2250, 3000, 4000];
/** How often /healthz is read while it is watched closely (setWatchClosely). */
export const OBS_CLOSE_WATCH_MS = 500;
/** How often a running CTD OBS's /healthz is read. */
export const OBS_HEALTH_INTERVAL_MS = 5000;
/**
 * How long CTD OBS gets to stop after SIGTERM before SIGKILL: it needs up to 30 s to quit cleanly
 * (docs/relay-pro/MAX-INTEGRATION.md). The Studio keeps the supervisor's 10 s.
 */
export const OBS_STOP_TIMEOUT_MS = 30_000;
/**
 * A running CTD OBS that has not answered /healthz for this long, while nothing of it arrives in
 * Relay, is restarted: it is hung, not busy, and there is no picture of it on air to lose. Three
 * reads in a row. Short enough that a frozen child is back and feeding before the show's 15 s
 * without a picture are over (its inputs go offline about 10 s after it froze).
 */
export const OBS_SILENT_RESTART_MS = 15_000;
/** A hung child gets this long after SIGTERM, not the 30 s of a clean quit: it is not answering. */
export const OBS_SILENT_STOP_TIMEOUT_MS = 3000;
/**
 * How far below Relay's own priority CTD OBS runs. While the processor is full, Relay's encodes and
 * pushes go first and CTD OBS draws fewer pictures: it repeats the last one, so the stream goes on.
 * The other way round the encodes fall behind and are cut off (docs/relay-pro/OBS.md, "On a busy server").
 */
export const OBS_NICENESS = 5;
/**
 * What Relay takes from CTD OBS's stdout and stderr: 8 KiB of a line (what the log keeps of one)
 * and 500 lines a second. OBS's start-up burst fits; a flood or a line without an end costs Relay
 * neither memory nor its log.
 */
export const OBS_OUTPUT_LIMITS: ChildOutputLimits = { maxLineBytes: 8192, maxLinesPerSecond: 500 };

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
  /**
   * Every time since Relay started that a new CTD OBS process replaced one: an admin's restart, and
   * the ones Relay made by itself (`crashes`). Not a start after it was switched on or stopped.
   */
  restarts: number;
  /**
   * How often CTD OBS ended badly since Relay started: it exited by itself and was restarted, it
   * hung and was killed, it crashed while being stopped (also when an admin or Relay asked for the
   * stop: isCrashExit), or it crashed while running and its own launcher started it again (the
   * launcher's `obs-exited` line). So it can be more than the restarts Relay made by itself.
   */
  crashes: number;
  lastExit: StudioExit | null;
  /** Why it isn't running when it should (bad setting, program missing, configuration error); null otherwise. */
  problem: string | null;
  since: string;
  /** The last /healthz report while it runs (a 200 or a 503 answer); null when it isn't running or didn't answer. */
  health: ObsHealth | null;
  /**
   * The profile this server's CTD OBS runs: its landscape and vertical inputs are what CTD OBS
   * sends to. It is CTD_OBS_RELAY_PROFILE as the child was given it at its last start (the
   * container's value, or another part's with addChildEnv), else the default profile; before the
   * first start, what Relay's own environment says. While CTD OBS is off it is the profile it
   * would run. What follows from it: feedsProfile().
   */
  profileId: string;
  /**
   * Only while Relay makes that profile's Vertical input from its Landscape one (no graphics card,
   * vertical canvas off: media/vertical-crop.ts): how that is going.
   */
  verticalFromLandscape?: VerticalFromLandscape;
  /**
   * Only while Relay has noticed something about the recording that the engine does not say
   * (studio/obs-record-watch.ts): it stands still, or a stop has not ended it.
   */
  recordTrouble?: RecordTrouble;
}

/** The `obs` block of GET /api/v1/status (additive): what an app needs, no pid or ports. */
export interface ApiObsStatus {
  enabled: boolean;
  state: StudioState;
  since: string;
  /** New processes since Relay started: an admin's restarts plus `crashes`. */
  restarts: number;
  /** How often CTD OBS ended badly: exited by itself, hung, or crashed while being stopped. v1.23. */
  crashes: number;
  problem: string | null;
  health: ObsHealth | null;
}

export interface Obs {
  readonly config: ObsConfig;
  /** The signed identity header R2's /obs/ proxy adds (the Studio's scheme, audience 'ctd-obs': identity.ts). */
  readonly identity: StudioIdentity;
  /** Once Relay listens: runs CTD OBS if it is on. */
  start(): void;
  /** Relay's shutdown: stops CTD OBS (and keeps it stopped); resolves once it has exited. */
  stop(): Promise<void>;
  /** The Settings toggle: saved, then applied (started or stopped); resolves with the new status. */
  setEnabled(enabled: boolean): Promise<ObsStatus>;
  /**
   * An admin's "start": runs it if it is on and isn't running (after an admin's stop, or after it
   * stopped for a configuration error). It never switches CTD OBS on: that is setEnabled.
   */
  startNow(): Promise<ObsStatus>;
  /**
   * An admin's "stop": stops it (SIGTERM, SIGKILL after 30 s) and keeps it stopped until startNow,
   * restart, the toggle switched on, or Relay's next start. The toggle is left as it is.
   */
  stopNow(): Promise<ObsStatus>;
  /** An admin's "restart": stops it if it runs, then runs it if it is on. */
  restart(): Promise<ObsStatus>;
  status(): ObsStatus;
  apiStatus(): ApiObsStatus;
  /**
   * Whether this server's CTD OBS feeds that profile: it is switched on (RELAY_PRO_OBS=1 or the
   * Settings toggle; whether its process runs right now does not matter) and the profile is the
   * one it runs (status().profileId). The one place that decides it. Today that is what Relay
   * tells the child, not something measured: nothing checks where CTD OBS really sends.
   * What depends on it: that profile's auto go-live is off unless someone turned it on for it
   * (orchestrator.ts). R4 (loopback media), which marks the inputs CTD OBS feeds, changes the
   * answer here and nowhere else, and calls serverObsFeedChanged() after a change.
   */
  feedsProfile(profileId: string): boolean;
  /**
   * More environment for the child from its next start on: CTD_OBS_* variables only (ObsChildEnv).
   * How the built-in link's CTD_OBS_RELAY_URL, CTD_OBS_RELAY_TOKEN_FILE and CTD_OBS_RELAY_PROFILE
   * (ObsRelayLinkEnv) and the media loopback's addresses reach it.
   */
  addChildEnv(more: ObsChildEnv): void;
  /**
   * How Relay knows whether CTD OBS is sending into it right now (the loopback media's publishing
   * state). Only with it is a hung child restarted (OBS_SILENT_RESTART_MS), and only while it
   * answers false: a child that still sends is never restarted under a show, however silent its
   * /healthz. Without it (tests, tools) a silent child is left alone.
   */
  setSendingCheck(sending: () => boolean): void;
  /**
   * Where the status reads `verticalFromLandscape` from (media/vertical-crop.ts status()): null
   * while Relay is not meant to make a vertical input. Without it the status never has the field.
   * It is handed the status it is being added to, so it never has to ask for it (asking would
   * come straight back here).
   */
  setVerticalSource(source: (status: ObsStatus) => VerticalFromLandscape | null): void;
  /**
   * Where the status reads `recordTrouble` from (studio/obs-record-watch.ts): null while nothing
   * is noticed. Handed the status it is being added to, as setVerticalSource's is.
   */
  setRecordSource(source: (status: ObsStatus) => RecordTrouble | null): void;
  /** Called after every /healthz read that was kept on the status (what it says may have changed). */
  onHealth(listener: () => void): void;
  /**
   * Called when the child is found not running: at each regular look that finds it so (every
   * OBS_HEALTH_INTERVAL_MS while it restarts or stays stopped) and once when it has been stopped
   * (an admin's stop or restart, the switch, a hung kill). No /healthz read is kept then, so
   * onHealth says nothing: what was noticed about the process that is gone no longer holds.
   */
  onNotRunning(listener: () => void): void;
  /**
   * Something happened that CTD OBS will report within seconds (an input it fed went offline: its
   * vertical canvas may have been switched off). Its /healthz is read now and a few more times
   * over the next seconds (OBS_LOOK_SOON_MS), not only at the next regular read. Nothing while it
   * is not running. A burst under way is not started again.
   */
  lookSoon(): void;
  /**
   * While `closely` answers true, /healthz is read every OBS_CLOSE_WATCH_MS (half a second) and not
   * only every OBS_HEALTH_INTERVAL_MS: for the time in which something CTD OBS may report at any
   * moment has to be acted on at once (it draws in software and sends the vertical input itself:
   * when its vertical canvas is switched off, Relay's own picture must take over). A read is one
   * short loopback request, and never more than one at a time.
   */
  setWatchClosely(closely: () => boolean): void;
  /** The obs-websocket password (R3's local link), or null before CTD OBS first started. */
  wsPassword(): string | null;
}

/** Signals a process dies of when it crashes, and the exit codes a launcher passes on for them (128 + signal). */
const CRASH_SIGNALS = new Set(['SIGSEGV', 'SIGABRT', 'SIGBUS', 'SIGILL', 'SIGFPE', 'SIGTRAP']);
/**
 * 137 as an exit CODE is the launcher's own: CTD OBS hung while stopping and the launcher killed
 * it after 25 s (a hang at stop). Relay's own SIGKILL of the launcher ends it by the signal, with
 * no code, and is not a crash.
 */
const CRASH_EXIT_CODES = new Set([139, 134, 135, 132, 136, 133, 137]);

/**
 * Whether an exit is a crash whoever asked the process to stop: it died of a fault (SIGSEGV,
 * SIGABRT…), or its launcher passed that on as 128 + signal (CTD OBS's launcher always exits with
 * a code: 134, 139, 135, 132, 136, 133, and 137 for one it had to kill because it hung while
 * stopping). A clean stop (0), SIGTERM (or 143), a configuration error (78), 1, and Relay's own
 * SIGKILL of one that would not stop (the signal, no code) are not.
 */
export function isCrashExit(exit: Pick<StudioExit, 'code' | 'signal'> | null): boolean {
  if (!exit) return false;
  return (exit.signal !== null && CRASH_SIGNALS.has(exit.signal)) || (exit.code !== null && CRASH_EXIT_CODES.has(exit.code));
}

/**
 * One line of the launcher's output that says CTD OBS itself crashed while running and was started
 * again inside the launcher: `{"event":"obs-exited","status":"139","signal":"SEGV"}`. Relay sees no
 * exit then (the launcher lives on), so this line is how the crash is counted.
 */
export function isObsExitedCrashLine(line: string): boolean {
  if (line.length > 512 || !line.includes('obs-exited')) return false;
  try {
    const v = JSON.parse(line) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const o = v as Record<string, unknown>;
    return o.event === 'obs-exited' && typeof o.signal === 'string' && o.signal.length > 0;
  } catch {
    return false;
  }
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
  /** Tests: OBS_LOOK_SOON_MS. */
  lookSoonMs?: readonly number[];
  /** Tests: OBS_CLOSE_WATCH_MS. */
  closeWatchMs?: number;
  /** Tests: OBS_SILENT_RESTART_MS. */
  silentRestartMs?: number;
  /** Tests: the health read (default: probeObsHealth on the web port). A report counts as a 200 answer, null as none. */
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
  const childEnv: ObsChildEnv[] = [...(opts.childEnv ?? [])];
  // Audience 'ctd-obs' (identity.ts): its own key (obs-config/, never overlay-config/) and its own aud claim, so an Overlay header is no good here.
  const identity = createObsIdentity({ file: config.identityFile, users: opts.users ?? (() => []), now: opts.now });
  const command = opts.supervisor?.command ?? config.command;
  const healthIntervalMs = opts.healthIntervalMs ?? OBS_HEALTH_INTERVAL_MS;
  const lookSoonMs = opts.lookSoonMs ?? OBS_LOOK_SOON_MS;
  const closeWatchMs = opts.closeWatchMs ?? OBS_CLOSE_WATCH_MS;
  const silentRestartMs = opts.silentRestartMs ?? OBS_SILENT_RESTART_MS;
  const testHealth = opts.fetchHealth;
  const probe: () => Promise<ObsHealthProbe> = testHealth
    ? async () => {
        const h = await testHealth();
        return { status: h ? 200 : null, health: h };
      }
    : () => probeObsHealth(config.webPort, { now });

  const readSetting = (): boolean => {
    try {
      const s = opts.settings?.get<Partial<ObsSetting> | null>(OBS_SETTINGS_KEY, null);
      return s?.enabled === true;
    } catch {
      return false;
    }
  };

  /** The profile an environment names for CTD OBS (CTD_OBS_RELAY_PROFILE), else the default profile. */
  const profileIn = (e: NodeJS.ProcessEnv): string => e.CTD_OBS_RELAY_PROFILE?.trim() || DEFAULT_PROFILE_ID;
  /**
   * The profile CTD OBS runs: what the child was told at its last start; until its first start,
   * what Relay's own environment says. A value another part gives with addChildEnv is read when
   * the child starts (those functions are called then and only then), so it counts from that start.
   */
  let profileId = profileIn(env);

  let sup: StudioSupervisor | null = null;
  let started = false; // Relay listens (start() was called) and hasn't shut down
  let shutDown = false;
  let offProblem: string | null = null; // why it is off when it should be on
  let held = false; // an admin stopped it: on, but kept stopped until asked to run again (not saved)
  let since = new Date(now()).toISOString();
  let restartsBefore = 0; // restarts Relay made by itself (crashes, hung kills) in earlier runs of the supervisor
  let adminRestarts = 0;
  let crashesAtStop = 0; // it crashed while being stopped (an admin's stop or restart, the switch, a hung kill's SIGTERM)
  let crashesInside = 0; // CTD OBS crashed while running and its launcher started it again (obs-exited lines)
  let lastExit: StudioExit | null = null;
  let health: ObsHealth | null = null;
  let healthPid: number | null = null; // the process that gave `health`: never shown for the one after it
  let healthTimer: NodeJS.Timeout | null = null;
  let applying: Promise<void> = Promise.resolve();

  const wanted = (): boolean => started && !shutDown && !held && (config.forced || readSetting());

  const stopHealth = (): void => {
    if (healthTimer) clearInterval(healthTimer);
    if (closeTimer) clearInterval(closeTimer);
    healthTimer = closeTimer = null;
    health = null;
    stopLookSoon();
  };

  /**
   * One read of the child's /healthz, kept on the status. One at a time: while a read is under way
   * the next asker gets the same one, so a child that answers slowly never has requests pile up.
   */
  let reading: Promise<ObsHealthProbe> | null = null;
  const healthListeners = new Set<() => void>();
  const notRunningListeners = new Set<() => void>();
  const sayNotRunning = (): void => {
    for (const fn of notRunningListeners) {
      try {
        fn();
      } catch (err) {
        log.warn({ error: err instanceof Error ? err.message : String(err) }, `${OBS_NAME}: a listener failed`);
      }
    }
  };
  let soonTimers: NodeJS.Timeout[] = [];
  let closeTimer: NodeJS.Timeout | null = null;
  let closely: (() => boolean) | null = null;
  const stopLookSoon = (): void => {
    for (const t of soonTimers) clearTimeout(t);
    soonTimers = [];
  };
  const readHealth = (): Promise<ObsHealthProbe> => {
    if (reading) return reading;
    const forRun = sup;
    const read = (async (): Promise<ObsHealthProbe> => {
      let p: ObsHealthProbe;
      try {
        p = await probe();
      } catch {
        p = { status: null, health: null };
      }
      // Only kept while that run is current: a read that comes back after a stop is dropped.
      if (sup && sup === forRun && ['starting', 'running'].includes(sup.status().state)) {
        health = p.health;
        healthPid = sup.status().pid;
        for (const fn of healthListeners) {
          try {
            fn();
          } catch (err) {
            log.warn({ error: err instanceof Error ? err.message : String(err) }, `${OBS_NAME}: a health listener failed`);
          }
        }
      }
      return p;
    })();
    reading = read;
    void read.finally(() => {
      if (reading === read) reading = null;
    });
    return read;
  };

  /**
   * A hung child. The supervisor restarts one that exits; one that is still there but answers
   * nothing (frozen, deadlocked) would stay `running` for good, with nothing sent and /obs/ dead.
   * Restarted once it has been silent for OBS_SILENT_RESTART_MS AND is not sending into Relay.
   */
  let sending: (() => boolean) | null = null;
  let verticalSource: ((status: ObsStatus) => VerticalFromLandscape | null) | null = null;
  let recordSource: ((status: ObsStatus) => RecordTrouble | null) | null = null;
  let silentSince: number | null = null;
  const watchSilence = (p: ObsHealthProbe, forRun: StudioSupervisor | null): void => {
    if (!sup || sup !== forRun || sup.status().state !== 'running' || p.status !== null) {
      silentSince = null;
      return;
    }
    silentSince ??= now();
    const silentMs = now() - silentSince;
    if (silentMs < silentRestartMs || !sending) return;
    let onAir: boolean;
    try {
      onAir = sending();
    } catch {
      onAir = true; // not known: leave it
    }
    if (onAir) return;
    silentSince = null;
    log.warn({ pid: sup.status().pid, silentMs }, `${OBS_NAME} is not answering and sends nothing: restarting it`);
    void apply({ hung: forRun });
  };

  const startHealth = (): void => {
    if (healthTimer) return;
    healthTimer = setInterval(() => {
      const state = sup?.status().state;
      const forRun = sup;
      if (state === 'running') void readHealth().then((p) => watchSilence(p, forRun));
      else if (state !== 'starting') {
        health = null; // restarting, stopped: nothing to show
        sayNotRunning();
      }
    }, healthIntervalMs);
    healthTimer.unref();
    // The closer watch: only reads (the silence watch stays with the regular read above).
    closeTimer = setInterval(() => {
      if (sup?.status().state !== 'running' || !closely) return;
      let now_: boolean;
      try {
        now_ = closely();
      } catch {
        now_ = false;
      }
      if (now_) void readHealth();
    }, closeWatchMs);
    closeTimer.unref();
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
      configProblem: OBS_CONFIG_PROBLEM,
      enabled: true,
      command: config.command,
      args: [],
      env: () => {
        const e = obsChildEnv(config, opts.config, env, childEnv);
        profileId = profileIn(e); // what this start of the child is told is what Relay goes by
        return e;
      },
      port: config.webPort,
      log,
      stopTimeoutMs: OBS_STOP_TIMEOUT_MS,
      niceness: OBS_NICENESS,
      outputLimits: OBS_OUTPUT_LIMITS,
      onLine: (line, stream) => {
        if (stream === 'stdout' && isObsExitedCrashLine(line)) crashesInside++;
      },
      prepare: () => {
        prepareObsDirs(config);
        ensureObsWsPassword(config.passwordFile);
        identity.ensure();
      },
      // Up once /healthz answers 200. A 503 is a report too (kept on the status), not "up" yet.
      ready: async () => (await readHealth()).status === 200,
      now,
      ...opts.supervisor,
    });
    sup.start();
    startHealth();
  };

  const halt = async (how: { timeoutMs?: number; hung?: boolean } = {}): Promise<void> => {
    const s = sup;
    if (!s) return;
    stopHealth();
    silentSince = null;
    const alive = s.status().pid !== null;
    await s.stop(how);
    const st = s.status();
    restartsBefore += st.restarts;
    lastExit = st.lastExit;
    // Asked to stop, and it crashed on the way out: a crash all the same (a hung one is counted by its caller).
    if (alive && !how.hung && !shutDown && isCrashExit(st.lastExit)) {
      crashesAtStop++;
      log.warn({ code: st.lastExit?.code ?? null, signal: st.lastExit?.signal ?? null }, `${OBS_NAME} crashed while it was being stopped`);
    }
    sup = null;
    since = new Date(now()).toISOString();
    sayNotRunning();
  };

  /**
   * Bring the child in line with what is wanted; calls run one after another. `before` runs in its
   * turn (an admin's hold or release); `fresh` stops a child that is there first (a restart), and
   * `retry` one that stopped for good (a configuration error), so it is started anew.
   */
  const apply = (how: { before?: () => void; fresh?: boolean; retry?: boolean; hung?: StudioSupervisor | null } = {}): Promise<void> => {
    applying = applying
      .then(async () => {
        how.before?.();
        if (how.hung) {
          // Still that run (an admin's stop or restart may have come first): killed quickly, and it counts as a restart.
          if (sup !== how.hung) return;
          await halt({ timeoutMs: OBS_SILENT_STOP_TIMEOUT_MS, hung: true });
          restartsBefore += 1;
        }
        if (how.fresh) {
          // An admin's restart of a process that is there counts as a restart (not as a crash).
          const replaces = sup !== null && sup.status().pid !== null;
          await halt();
          if (replaces && wanted()) adminRestarts++;
        } else if (how.retry && sup?.status().state === 'stopped') await halt();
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

  /** The status, with what the media side says of the vertical input while CTD OBS is switched on. */
  const status = (): ObsStatus => {
    const own = ownStatus();
    const made = own.enabled ? (verticalSource?.(own) ?? null) : null;
    const trouble = own.enabled ? (recordSource?.(own) ?? null) : null;
    return made || trouble ? { ...own, ...(made ? { verticalFromLandscape: made } : {}), ...(trouble ? { recordTrouble: trouble } : {}) } : own;
  };

  const ownStatus = (): ObsStatus => {
    const setting = readSetting();
    const enabled = config.forced || setting;
    const base = { enabled, forced: config.forced, setting, webPort: config.webPort, wsPort: config.wsPort, profileId };
    if (sup) {
      const s = sup.status();
      return { ...base, state: s.state, pid: s.pid, restarts: restartsBefore + s.restarts + adminRestarts, crashes: restartsBefore + s.restarts + crashesAtStop + crashesInside, lastExit: s.lastExit, problem: s.problem, since: s.since, health: (s.state === 'running' || s.state === 'starting') && healthPid === s.pid ? health : null };
    }
    // Not running: switched off (disabled), or on but stopped (by an admin, or unable to start), with the reason.
    const problem = enabled ? (held ? OBS_HELD_PROBLEM : (offProblem ?? config.problem)) : null;
    return { ...base, state: enabled && problem ? 'stopped' : 'disabled', pid: null, restarts: restartsBefore + adminRestarts, crashes: restartsBefore + crashesAtStop + crashesInside, lastExit, problem, since, health: null };
  };

  return {
    config,
    identity,
    start() {
      if (started || shutDown) return;
      started = true;
      if (!wanted()) log.info(config.problem ? { problem: config.problem } : {}, `${OBS_NAME} is off (RELAY_PRO_OBS=0 is set, and the saved switch is off)`);
      void apply();
    },
    async stop() {
      shutDown = true;
      await apply();
    },
    async setEnabled(enabled) {
      opts.settings?.set(OBS_SETTINGS_KEY, { enabled } satisfies ObsSetting);
      log.info({ enabled, forced: config.forced }, `${OBS_NAME} switched ${enabled ? 'on' : 'off'} in Settings${!enabled && config.forced ? ' (RELAY_PRO_OBS=1 keeps it on)' : ''}`);
      // Switching it (either way) ends an admin's stop: the switch says what is wanted from here on.
      await apply({ before: () => (held = false) });
      return status();
    },
    async startNow() {
      await apply({ before: () => (held = false), retry: true });
      return status();
    },
    async stopNow() {
      // Only something that is on can be held stopped; off stays plain off.
      await apply({ before: () => (held = !shutDown && (config.forced || readSetting())) });
      return status();
    },
    async restart() {
      await apply({ before: () => (held = false), fresh: true });
      return status();
    },
    status,
    apiStatus() {
      const s = status();
      return { enabled: s.enabled, state: s.state, since: s.since, restarts: s.restarts, crashes: s.crashes, problem: s.problem, health: s.health };
    },
    feedsProfile(asked) {
      return (config.forced || readSetting()) && asked === profileId;
    },
    addChildEnv(more) {
      childEnv.push(more);
    },
    setSendingCheck(check) {
      sending = check;
    },
    setVerticalSource(source) {
      verticalSource = source;
    },
    setRecordSource(source) {
      recordSource = source;
    },
    onHealth(listener) {
      healthListeners.add(listener);
    },
    onNotRunning(listener) {
      notRunningListeners.add(listener);
    },
    setWatchClosely(fn) {
      closely = fn;
    },
    lookSoon() {
      if (shutDown || soonTimers.length > 0 || sup?.status().state !== 'running') return;
      soonTimers = lookSoonMs.map((ms, i) => {
        const t = setTimeout(() => {
          if (i === lookSoonMs.length - 1) soonTimers = [];
          if (sup?.status().state === 'running') void readHealth();
        }, ms);
        t.unref();
        return t;
      });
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

/**
 * Whether these services' CTD OBS feeds that profile (Obs.feedsProfile): true or false, or null
 * when no CTD OBS is bound (tests, tools), which is not the same as "it does not". Never throws.
 */
export function serverObsFeeds(services: object, profileId: string): boolean | null {
  try {
    const obs = obsOf(services);
    return obs ? obs.feedsProfile(profileId) : null;
  } catch {
    return null;
  }
}

/** The part of a go-live engine that follows what CTD OBS feeds (SessionOrchestrator has it). */
interface FollowsServerObs {
  serverObsChanged?(): void;
}

/**
 * Say that what this server's CTD OBS feeds may have changed: it was switched on or off, or was
 * started anew and told another profile. Every profile's go-live engine looks again and tells its dashboards.
 * Each engine also looks by itself whenever it is asked for its state while offline, so a call
 * that is missed delays what a dashboard shows, never the rule itself.
 */
export function serverObsFeedChanged(services: { orchestrators: { all(): readonly object[] } }): void {
  let all: readonly FollowsServerObs[];
  try {
    all = services.orchestrators.all();
  } catch {
    return;
  }
  for (const orch of all) {
    try {
      orch.serverObsChanged?.();
    } catch {
      // one profile's engine never stops the others from being told
    }
  }
}

/**
 * The `obs` block for GET /api/v1/status: CTD OBS's status while it is switched on, else null (off,
 * or no CTD OBS bound), so that with it off the answer is what it was before. Never throws: the
 * child's state is never a reason for Relay's own status to fail.
 */
export function apiObsStatusOf(services: object): ApiObsStatus | null {
  try {
    const status = obsOf(services)?.apiStatus();
    return status?.enabled ? status : null;
  } catch {
    return null;
  }
}

/** Where CTD OBS is and whether it is on, for a log line (no secrets: file paths only). */
export function describeObs(obs: Obs): Record<string, unknown> {
  const c = obs.config;
  return { forced: c.forced, command: c.command, webPort: c.webPort, wsPort: c.wsPort, dataDir: c.dataDir, configDir: c.configDir };
}
