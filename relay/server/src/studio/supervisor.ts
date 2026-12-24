// The Studio supervisor: CTD Overlay as a child process of Relay, the way Relay runs MediaMTX and
// FFmpeg. Started once Relay listens; restarted with backoff when it exits (1 s, doubling to 30 s,
// back to 1 s once it stayed up a minute); its JSON log lines go to Relay's log; stopped with
// SIGTERM, then SIGKILL after 10 s, when Relay shuts down. Nothing here ever throws into Relay:
// Overlay failing (or missing) is a state on Relay's status, and streaming never waits on it.

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { Logger } from 'pino';

export type StudioState = 'starting' | 'running' | 'restarting' | 'stopped' | 'disabled';

export interface StudioExit {
  code: number | null;
  signal: string | null;
  at: string;
  /** How long that run lasted. */
  uptimeMs: number;
}

export interface StudioStatus {
  state: StudioState;
  pid: number | null;
  port: number;
  /** Restarts since Relay started (not counting the first start). */
  restarts: number;
  lastExit: StudioExit | null;
  /** Why it is stopped or disabled when that isn't by choice; null otherwise. */
  problem: string | null;
  /** When the state last changed (ISO 8601). */
  since: string;
}

export interface StudioBackoff {
  initialMs: number;
  maxMs: number;
  /** A run at least this long resets the delay to initialMs. */
  resetAfterMs: number;
}

export const DEFAULT_BACKOFF: StudioBackoff = { initialMs: 1000, maxMs: 30_000, resetAfterMs: 60_000 };
export const DEFAULT_STOP_TIMEOUT_MS = 10_000;
/** Overlay's exit code for a configuration error (EX_CONFIG): restarting can't fix it. */
export const EXIT_CONFIG = 78;

/**
 * Limits on what Relay takes from a child's stdout and stderr. A child Relay doesn't own the code
 * of (CTD OBS: obs.ts) sets them, so no line of any length and no flood of lines can grow Relay's
 * memory or keep it busy logging. Without them every line is forwarded, as for the Studio.
 */
export interface ChildOutputLimits {
  /** A line longer than this many bytes is cut here; the rest of it is read and thrown away. */
  maxLineBytes: number;
  /** Lines forwarded to Relay's log in any one second (stdout and stderr together); the rest is counted (in bytes), not logged. */
  maxLinesPerSecond: number;
}

export interface StudioSupervisorOptions {
  /** The child's name in log lines (default: 'Studio (CTD Overlay)'; CTD OBS uses its own: obs.ts). */
  name?: string;
  /** The problem shown when the child exits with EXIT_CONFIG (default: Overlay's SKP_* hint). */
  configProblem?: string;
  /** The status line when it is off without a problem (default: Overlay's STUDIO=off). */
  offMessage?: string;
  enabled: boolean;
  /** Why it is disabled when it should run (shown on the status). */
  problem?: string | null;
  command: string;
  args: string[];
  cwd?: string;
  /** The child's environment, read at every start. */
  env: () => NodeJS.ProcessEnv;
  port: number;
  log: Pick<Logger, 'info' | 'warn' | 'error' | 'debug'>;
  /** Runs before every start (directories); a throw is that start failing. */
  prepare?: () => void;
  /** True once the child serves (default: GET http://127.0.0.1:<port>/healthz answers 200). */
  ready?: () => Promise<boolean>;
  /** Runs each time the child has become ready (every start and restart). Never throws into Relay. */
  onReady?: () => void;
  readyIntervalMs?: number;
  backoff?: Partial<StudioBackoff>;
  stopTimeoutMs?: number;
  /**
   * How far below Relay's own priority the child runs (`nice`; default: at the same). Set at every
   * start, and what the child starts gets it too. It only counts while the processor is full.
   */
  niceness?: number;
  /** Limits on the child's output (default: none, every line is forwarded). */
  outputLimits?: ChildOutputLimits;
  /** Every line of the child's output Relay takes (within the limits), beside logging it. Never throws into Relay. */
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
  now?: () => number;
  /** Tests: a stand-in for child_process.spawn (its child's pid is made up, so `niceness` is not applied to it). */
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
}

export interface StudioSupervisor {
  start(): void;
  /** Stop it (and its restarts); resolves once the child has exited. `timeoutMs`: SIGKILL after this long instead of the usual wait. */
  stop(how?: { timeoutMs?: number }): Promise<void>;
  status(): StudioStatus;
}

/** GET /healthz on Overlay's port over loopback: 200 is up. Never rejects. */
export function probeHealth(port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: timeoutMs, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

/** Put a process this far below Relay's own priority. */
function lowerPriority(pid: number, by: number): void {
  try {
    os.setPriority(pid, Math.min(os.constants.priority.PRIORITY_LOW, os.getPriority() + by));
  } catch {
    // already gone, or not permitted: it runs at Relay's own priority
  }
}

type LogFn = (obj: object, msg: string) => void;

/**
 * One line of the child's output into Relay's log. Overlay writes JSON lines ({ ts, level, msg,
 * component, context }, already redacted); anything else (a Node crash's stack) is logged as text,
 * stderr as a warning.
 */
export function forwardLogLine(log: StudioSupervisorOptions['log'], line: string, stream: 'stdout' | 'stderr'): void {
  const text = line.length > 8192 ? `${line.slice(0, 8192)}…` : line;
  if (!text.trim()) return;
  let entry: unknown;
  try {
    entry = text.trimStart().startsWith('{') ? JSON.parse(text) : undefined;
  } catch {
    entry = undefined;
  }
  if (entry && typeof entry === 'object' && typeof (entry as { msg?: unknown }).msg === 'string') {
    const { level, msg, component, context } = entry as { level?: unknown; msg: string; component?: unknown; context?: unknown };
    const at: LogFn = (level === 'error' ? log.error : level === 'warn' ? log.warn : level === 'debug' ? log.debug : log.info).bind(log) as LogFn;
    at({ ...(typeof component === 'string' ? { component } : {}), ...(context !== undefined ? { context } : {}) }, msg);
    return;
  }
  const at: LogFn = (stream === 'stderr' ? log.warn : log.info).bind(log) as LogFn;
  at({ stream }, text);
}

/** How many lines may still be forwarded this second, and how much of the child's output was not. */
export interface LineBudget {
  /** Takes one line from this second's budget; false when there is none left. */
  take(): boolean;
  /** True when this second's budget is used up. */
  exhausted(): boolean;
  /** Counts output that was not forwarded, in bytes. */
  drop(bytes: number): void;
  /** Reports what is counted now and stops the timer. */
  close(): void;
}

/**
 * `maxLinesPerSecond` lines in any one second. What is over is counted in bytes (counting lines
 * would mean reading them) and reported with `onDropped`, at most once a second.
 */
export function createLineBudget(maxLinesPerSecond: number, onDropped: (bytes: number) => void, now: () => number = Date.now): LineBudget {
  let windowStart = now();
  let used = 0;
  let dropped = 0;
  let timer: NodeJS.Timeout | null = null;
  const roll = (): void => {
    const t = now();
    if (t - windowStart >= 1000 || t < windowStart) {
      windowStart = t;
      used = 0;
    }
  };
  const report = (): void => {
    timer = null;
    if (dropped === 0) return;
    const n = dropped;
    dropped = 0;
    try {
      onDropped(n);
    } catch {
      // logging must never take Relay down
    }
  };
  return {
    take() {
      roll();
      if (used >= maxLinesPerSecond) return false;
      used++;
      return true;
    },
    exhausted() {
      roll();
      return used >= maxLinesPerSecond;
    },
    drop(bytes) {
      if (bytes <= 0) return;
      dropped += bytes;
      if (!timer) {
        timer = setTimeout(report, 1000);
        timer.unref();
      }
    },
    close() {
      if (timer) clearTimeout(timer);
      report();
    },
  };
}

const NEWLINE = 0x0a;

/**
 * The child's output, line by line, within limits. Relay holds at most `maxLineBytes` of a line,
 * however long the child makes it (a line without an end is read and thrown away as it comes), and
 * hands on at most the budget's lines a second. While the budget is used up, a chunk of the child's
 * output costs one look for its last line end: nothing of it is kept, decoded or split. The pipe is
 * always read, so a child that floods is never blocked on it and Relay never buffers it.
 */
export function followBounded(stream: Readable, limits: ChildOutputLimits, budget: LineBudget, onLine: (line: string) => void): void {
  let decoder = new StringDecoder('utf8');
  let partial = '';
  let partialBytes = 0;
  // collect: `partial` grows. cut: it is full; the rest of the line is thrown away and the cut line
  // is handed on at its end. skip: the whole line is thrown away (the budget ran out during it).
  let mode: 'collect' | 'cut' | 'skip' = 'collect';

  const reset = (next: 'collect' | 'skip'): void => {
    partial = '';
    partialBytes = 0;
    decoder = new StringDecoder('utf8');
    mode = next;
  };

  /** The line under way ends: handed on if it may be, then a new one begins. */
  const endLine = (): void => {
    if (mode !== 'skip') {
      if (budget.take()) {
        if (mode === 'collect') partial += decoder.end();
        onLine(mode === 'cut' ? `${partial}…` : partial.endsWith('\r') ? partial.slice(0, -1) : partial);
      } else budget.drop(partialBytes + 1);
    }
    reset('collect');
  };

  stream.on('data', (data: Buffer | string) => {
    const chunk = typeof data === 'string' ? Buffer.from(data) : data;
    let from = 0;
    while (from < chunk.length) {
      if (budget.exhausted()) {
        // Nothing more is handed on this second: the rest of the chunk is counted and let go. Bytes
        // after its last line end begin (or go on with) a line that isn't handed on either.
        budget.drop(partialBytes + chunk.length - from);
        reset(chunk.lastIndexOf(NEWLINE) === chunk.length - 1 ? 'collect' : 'skip');
        return;
      }
      const nl = chunk.indexOf(NEWLINE, from);
      const end = nl === -1 ? chunk.length : nl;
      if (mode === 'collect' && end > from) {
        const room = limits.maxLineBytes - partialBytes;
        const take = Math.min(end - from, room);
        if (take > 0) {
          partial += decoder.write(chunk.subarray(from, from + take));
          partialBytes += take;
        }
        if (end - from > room) {
          partial += decoder.end();
          mode = 'cut';
        }
      }
      if (nl === -1) return;
      endLine();
      from = nl + 1;
    }
  });
  stream.on('end', () => {
    if (partialBytes > 0) endLine();
    reset('collect');
  });
  stream.on('error', () => {});
}

export function createStudioSupervisor(opts: StudioSupervisorOptions): StudioSupervisor {
  const backoff = { ...DEFAULT_BACKOFF, ...opts.backoff };
  const stopTimeoutMs = opts.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
  const readyIntervalMs = opts.readyIntervalMs ?? 500;
  const now = opts.now ?? Date.now;
  const spawn = opts.spawn ?? nodeSpawn;
  const ready = opts.ready ?? (() => probeHealth(opts.port));
  const { log } = opts;
  const name = opts.name ?? 'Studio (CTD Overlay)';

  let state: StudioState = opts.enabled ? 'stopped' : 'disabled';
  let since = new Date(now()).toISOString();
  let problem: string | null = opts.problem ?? null;
  let child: ChildProcess | null = null;
  let startedAt = 0;
  let restarts = 0;
  let attempt = 0; // consecutive quick exits: the next delay is initialMs * 2^attempt
  let lastExit: StudioExit | null = null;
  let restartTimer: NodeJS.Timeout | null = null;
  let readyTimer: NodeJS.Timeout | null = null;
  let stopping = false;
  let exited: Promise<void> = Promise.resolve();

  const setState = (next: StudioState): void => {
    if (next === state) return;
    state = next;
    since = new Date(now()).toISOString();
  };

  // Relay exiting without its shutdown (a crash, the forced exit): don't leave Overlay holding its port.
  const onParentExit = (): void => {
    try {
      child?.kill('SIGTERM');
    } catch {
      // already gone
    }
  };

  // With output limits: one budget of lines a second for the child's stdout and stderr together.
  const limits = opts.outputLimits;
  const budget = limits
    ? createLineBudget(limits.maxLinesPerSecond, (bytes) => log.warn({ droppedBytes: bytes, maxLinesPerSecond: limits.maxLinesPerSecond }, `${name} writes more than Relay logs (${limits.maxLinesPerSecond} lines a second): ${bytes} bytes of its output were not logged`))
    : null;

  const follow = (stream: Readable | null, which: 'stdout' | 'stderr'): void => {
    if (!stream) return;
    const forward = (line: string): void => {
      try {
        forwardLogLine(log, line, which);
      } catch {
        // logging must never take Relay down
      }
      try {
        opts.onLine?.(line, which);
      } catch {
        // nor must whoever reads the lines
      }
    };
    if (limits && budget) {
      followBounded(stream, limits, budget, forward);
      return;
    }
    const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
    lines.on('line', forward);
    lines.on('error', () => {});
  };

  const pollReady = (proc: ChildProcess): void => {
    readyTimer = setTimeout(() => {
      readyTimer = null;
      if (child !== proc || state !== 'starting') return;
      void ready().then(
        (ok) => {
          if (child !== proc || state !== 'starting') return;
          if (ok) {
            setState('running');
            log.info({ pid: proc.pid, port: opts.port }, `${name} is running`);
            try {
              opts.onReady?.();
            } catch (err) {
              log.warn({ error: err instanceof Error ? err.message : String(err) }, `${name}: what runs when it is ready failed`);
            }
          } else pollReady(proc);
        },
        () => pollReady(proc),
      );
    }, readyIntervalMs);
    readyTimer.unref();
  };

  const scheduleRestart = (): void => {
    const delay = Math.min(backoff.initialMs * 2 ** attempt, backoff.maxMs);
    attempt++;
    setState('restarting');
    log.warn({ inMs: delay, restarts: restarts + 1 }, `${name} restarts`);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (stopping) return;
      restarts++;
      launch();
    }, delay);
    restartTimer.unref();
  };

  function launch(): void {
    setState('starting');
    problem = null;
    let proc: ChildProcess;
    try {
      opts.prepare?.();
      proc = spawn(opts.command, opts.args, { cwd: opts.cwd, env: opts.env(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      problem = `could not start: ${err instanceof Error ? err.message : String(err)}`;
      log.error({ error: problem }, `${name} could not start`);
      lastExit = { code: null, signal: null, at: new Date(now()).toISOString(), uptimeMs: 0 };
      scheduleRestart();
      return;
    }
    child = proc;
    startedAt = now();
    // At once, while the child is one thread: Linux keeps a priority per thread, and only what that thread starts later gets it too.
    if (opts.niceness && !opts.spawn && proc.pid !== undefined) lowerPriority(proc.pid, opts.niceness);
    let done = false;
    let resolveExited: () => void = () => {};
    exited = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });
    follow(proc.stdout, 'stdout');
    follow(proc.stderr, 'stderr');

    const finish = (code: number | null, signal: string | null, error?: Error): void => {
      if (done) return;
      done = true;
      if (readyTimer) clearTimeout(readyTimer);
      readyTimer = null;
      const uptimeMs = now() - startedAt;
      lastExit = { code, signal, at: new Date(now()).toISOString(), uptimeMs };
      if (child === proc) child = null;
      resolveExited();
      budget?.close(); // what wasn't logged is reported with the exit, not a second later
      if (stopping) {
        setState('stopped');
        log.info({ code, signal }, `${name} stopped`);
        return;
      }
      if (error) problem = `could not start: ${error.message}`;
      if (code === EXIT_CONFIG) {
        // Its configuration is wrong (it said why in the log): a restart would fail the same way.
        problem = opts.configProblem ?? 'configuration error (see the log); fix the SKP_* settings and restart Relay';
        setState('stopped');
        log.error({ code }, `${name} stopped: configuration error`);
        return;
      }
      if (uptimeMs >= backoff.resetAfterMs) attempt = 0;
      log.warn({ code, signal, uptimeMs, ...(error ? { error: error.message } : {}) }, `${name} exited`);
      scheduleRestart();
    };
    proc.on('exit', (code, signal) => finish(code, signal));
    // A spawn that failed (ENOENT, EACCES) has no exit event.
    proc.on('error', (err) => {
      if (proc.pid === undefined) finish(null, null, err);
      else log.warn({ error: err.message }, `${name} process error`);
    });
    log.info({ pid: proc.pid, port: opts.port }, `${name} starting`);
    pollReady(proc);
  }

  return {
    start() {
      if (!opts.enabled) {
        if (problem) log.warn({ problem }, `${name} is off`);
        else log.info(opts.offMessage ?? `${name} is off (STUDIO=off)`);
        return;
      }
      if (child || restartTimer || stopping) return;
      process.on('exit', onParentExit);
      launch();
    },

    async stop(how = {}) {
      if (!opts.enabled) return;
      stopping = true;
      process.off('exit', onParentExit);
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      const proc = child;
      if (!proc) {
        setState('stopped');
        return;
      }
      const wait = exited;
      try {
        proc.kill('SIGTERM');
      } catch {
        // already gone
      }
      const kill = setTimeout(() => {
        log.warn({ pid: proc.pid }, `${name} did not stop in time; killing it`);
        try {
          proc.kill('SIGKILL');
        } catch {
          // already gone
        }
      }, how.timeoutMs ?? stopTimeoutMs);
      kill.unref();
      await wait;
      clearTimeout(kill);
    },

    status() {
      return { state, pid: child?.pid ?? null, port: opts.port, restarts, lastExit, problem, since };
    },
  };
}
