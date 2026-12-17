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
/** The most Relay reads of one answer; a longer one is malformed. */
export const MAX_BODY = 64 * 1024;
/** The whole read, connecting included, takes no longer than this. */
export const OBS_HEALTH_TIMEOUT_MS = 2000;
const NO_ANSWER: ObsHealthProbe = { status: null, health: null };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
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
