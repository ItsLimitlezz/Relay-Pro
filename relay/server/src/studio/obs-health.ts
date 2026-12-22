// CTD OBS's GET /healthz on its web port, over loopback (docs/relay-pro/OBS.md):
// { ok, obs: 'running' | 'starting' | 'crashed', outputs: { landscape, vertical }, fps, cpu, skippedFrames },
// answered with 200 when `ok` is true and with 503 when it is not (OBS still starting or crashed, an
// output in error, a low frame rate). Both are reports and both are kept: the 503 one is the one
// that says what is wrong. Only these fields are kept, each type-checked: whatever else the body
// holds never reaches Relay's status.
//
// A read never throws, never takes longer than its time limit, keeps at most MAX_BODY bytes, and
// always closes its socket: a child that hangs, answers without end or answers with rubbish costs
// Relay one short-lived request.

import http from 'node:http';

/** OBS itself inside CTD OBS; 'unknown' when the answer didn't say (a malformed answer). */
export type ObsEngineState = 'running' | 'starting' | 'crashed' | 'unknown';
/** One output as CTD OBS reports it: a state word ('off', 'starting', 'live', 'error' …) or true/false. */
export type ObsOutputHealth = string | boolean | null;

export interface ObsHealth {
  /** True only when the answer said so. */
  ok: boolean;
  /** OBS itself inside CTD OBS (the web server can answer while OBS has crashed). */
  obs: ObsEngineState;
  outputs: { landscape: ObsOutputHealth; vertical: ObsOutputHealth };
  fps: number | null;
  /** CPU use in percent, as CTD OBS reports it. */
  cpu: number | null;
  skippedFrames: number | null;
  /**
   * How CTD OBS draws its picture, only when it says so: `software` is no GPU (Mesa llvmpipe on the
   * CPU), `gpu` a graphics card. Absent while it does not report it.
   */
  renderer?: 'software' | 'gpu';
  /** The graphics renderer's own name ("llvmpipe (LLVM 19.1.7, 256 bits)"), only when reported. */
  rendererName?: string;
  /**
   * Whether CTD OBS's vertical canvas is on, only when it says so. Absent (an older build) means
   * on. While it is off CTD OBS sends landscape only and `outputs.vertical` reads "off".
   */
  verticalCanvas?: boolean;
  /**
   * The frame rate CTD OBS is set to send (its video settings: 30, 29.97 …), only when it says so.
   * `fps` is what it really draws; less than this means frames are sent twice.
   */
  fpsTarget?: number;
  /**
   * The average time one frame takes to draw, in milliseconds, only when it says so. Near the
   * frame's own time (33 ms at 30 fps) means the server can't draw the picture fast enough.
   */
  renderTimeMs?: number;
  /** Frames it could not draw in time since it started (render lag), only when it says so. */
  renderLagged?: number;
  /** Frames it could not encode in time since it started (encoding lag), only when it says so. */
  encodeLagged?: number;
  /** Memory it uses, in megabytes, only when it says so. */
  memoryMb?: number;
  /**
   * Its recording, only when it says so: running, paused, the running time and the last file's name
   * (never a path), and how many bytes it has written to it so far when it says that too.
   */
  record?: { active: boolean; paused: boolean; timecode: string; lastFile?: string; bytes?: number };
  /** When Relay read it (ISO 8601). */
  at: string;
}

/** One read of /healthz. */
export interface ObsHealthProbe {
  /** The HTTP status it answered with; null when it didn't answer in time (nothing listening, a hang, a cut-off answer). */
  status: number | null;
  /** Its report, for the contract's two answers (200 and 503); null for anything else. */
  health: ObsHealth | null;
}

const ENGINE = new Set<string>(['running', 'starting', 'crashed']);
/** `{ [key]: value }` when there is a value, else nothing: a field the answer did not have stays absent. */
const only = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } => (value === undefined ? {} : ({ [key]: value } as { [P in K]?: V }));
/** The most Relay reads of one answer; a longer one is malformed. */
export const MAX_BODY = 64 * 1024;
/** The whole read, connecting included, takes no longer than this. */
export const OBS_HEALTH_TIMEOUT_MS = 2000;
const NO_ANSWER: ObsHealthProbe = { status: null, health: null };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** A count or an amount: finite and not negative, else nothing. */
const amount = (v: unknown, max: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined);
/** A recording's file NAME: printable, no path in it. */
const fileName = (v: unknown): string | undefined => (typeof v === 'string' && /^[^\\/\u0000-\u001f\u007f]{1,200}$/.test(v) && v !== '.' && v !== '..' ? v : undefined);

/** The engine's word on its recording, read field by field: a file is a name, never a path. */
export function parseObsRecord(v: unknown): ObsHealth['record'] | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r.active !== 'boolean') return undefined;
  const lastFile = fileName(r.lastFile);
  return {
    active: r.active,
    paused: r.paused === true,
    timecode: typeof r.timecode === 'string' && /^[0-9:.,]{0,16}$/.test(r.timecode) ? r.timecode : '',
    ...(lastFile ? { lastFile } : {}),
    ...only('bytes', amount(r.bytes, Number.MAX_SAFE_INTEGER)),
  };
}

const output = (v: unknown): ObsOutputHealth => (typeof v === 'boolean' ? v : typeof v === 'string' && /^[a-z_-]{1,32}$/i.test(v) ? v : null);

/**
 * The fields Relay keeps from a /healthz body (anything else, or a bad type, is dropped). A body
 * that isn't the contract's object is a report all the same: not ok, OBS 'unknown', nothing else.
 */
export function parseObsHealth(body: unknown, at: string): ObsHealth {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const outs = b.outputs && typeof b.outputs === 'object' ? (b.outputs as Record<string, unknown>) : {};
  return {
    ok: b.ok === true,
    obs: typeof b.obs === 'string' && ENGINE.has(b.obs) ? (b.obs as ObsEngineState) : 'unknown',
    outputs: { landscape: output(outs.landscape), vertical: output(outs.vertical) },
    fps: num(b.fps),
    cpu: num(b.cpu),
    skippedFrames: num(b.skippedFrames),
    ...(b.renderer === 'software' || b.renderer === 'gpu' ? { renderer: b.renderer } : {}),
    // A name to show, nothing else: printable, one line, short.
    ...(typeof b.rendererName === 'string' && /^[\x20-\x7e]{1,120}$/.test(b.rendererName) ? { rendererName: b.rendererName } : {}),
    ...(typeof b.verticalCanvas === 'boolean' ? { verticalCanvas: b.verticalCanvas } : {}),
    ...(typeof b.fpsTarget === 'number' && Number.isFinite(b.fpsTarget) && b.fpsTarget > 0 && b.fpsTarget <= 1000 ? { fpsTarget: b.fpsTarget } : {}),
    ...only('renderTimeMs', amount(b.renderTimeMs, 60_000)),
    ...only('renderLagged', amount(b.renderLagged, Number.MAX_SAFE_INTEGER)),
    ...only('encodeLagged', amount(b.encodeLagged, Number.MAX_SAFE_INTEGER)),
    ...only('memoryMb', amount(b.memoryMb, 16_777_216)),
    ...only('record', parseObsRecord(b.record)),
    at,
  };
}

/**
 * GET http://127.0.0.1:<port>/healthz, once: its status and, for a 200 or a 503, its report.
 * Never rejects. Resolves within `timeoutMs` whatever the child does, and the socket is closed by
 * then.
 */
export function probeObsHealth(port: number, opts: { timeoutMs?: number; now?: () => number } = {}): Promise<ObsHealthProbe> {
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? OBS_HEALTH_TIMEOUT_MS;
  return new Promise((resolve) => {
    let settled = false;
    let req: http.ClientRequest | null = null;
    const finish = (probe: ObsHealthProbe): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      req?.destroy(); // whatever is left of the answer is not read
      resolve(probe);
    };
    // A limit on the whole read, not on its idle time: an answer that drips in never holds it open.
    const deadline = setTimeout(() => finish(NO_ANSWER), timeoutMs);
    deadline.unref();
    try {
      req = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: timeoutMs, agent: false, headers: { accept: 'application/json' } }, (res) => {
        const status = res.statusCode ?? 0;
        if (status !== 200 && status !== 503) {
          finish({ status, health: null });
          return;
        }
        const report = (body: unknown): ObsHealthProbe => ({ status, health: parseObsHealth(body, new Date(now()).toISOString()) });
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY) finish(report(null)); // too long to be the contract's answer
          else chunks.push(c);
        });
        res.on('end', () => {
          let body: unknown = null;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            body = null; // it answered, with nothing we can read
          }
          finish(report(body));
        });
        res.on('error', () => finish(NO_ANSWER));
        res.on('aborted', () => finish(NO_ANSWER));
      });
      req.on('timeout', () => finish(NO_ANSWER));
      req.on('error', () => finish(NO_ANSWER));
    } catch {
      finish(NO_ANSWER);
    }
  });
}

/** The report of one read (a 200 or a 503 answer), else null. Never rejects. */
export async function fetchObsHealth(port: number, opts: { timeoutMs?: number; now?: () => number } = {}): Promise<ObsHealth | null> {
  return (await probeObsHealth(port, opts)).health;
}
