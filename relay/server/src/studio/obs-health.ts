// CTD OBS's GET /healthz on its web port, over loopback (docs/relay-pro/OBS.md):
// { ok, obs: 'running' | 'starting' | 'crashed', outputs: { landscape, vertical }, fps, cpu, skippedFrames }.
// Only these fields are kept, each type-checked: whatever else the body holds never reaches
// Relay's status.

import http from 'node:http';

export type ObsEngineState = 'running' | 'starting' | 'crashed';
/** One output as CTD OBS reports it: a state word ('active', 'reconnecting' …) or true/false. */
export type ObsOutputHealth = string | boolean | null;

export interface ObsHealth {
  ok: boolean;
  /** OBS itself inside CTD OBS (the web server can answer while OBS has crashed). */
  obs: ObsEngineState | null;
  outputs: { landscape: ObsOutputHealth; vertical: ObsOutputHealth };
  fps: number | null;
  /** CPU use in percent, as CTD OBS reports it. */
  cpu: number | null;
  skippedFrames: number | null;
  /** When Relay read it (ISO 8601). */
  at: string;
}

const ENGINE = new Set<string>(['running', 'starting', 'crashed']);
const MAX_BODY = 64 * 1024;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const output = (v: unknown): ObsOutputHealth => (typeof v === 'boolean' ? v : typeof v === 'string' && /^[a-z_-]{1,32}$/i.test(v) ? v : null);

/** The fields Relay keeps from a /healthz body (anything else, or a bad type, is dropped). */
export function parseObsHealth(body: unknown, at: string): ObsHealth {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const outs = b.outputs && typeof b.outputs === 'object' ? (b.outputs as Record<string, unknown>) : {};
  return {
    ok: b.ok === true,
    obs: typeof b.obs === 'string' && ENGINE.has(b.obs) ? (b.obs as ObsEngineState) : null,
    outputs: { landscape: output(outs.landscape), vertical: output(outs.vertical) },
    fps: num(b.fps),
    cpu: num(b.cpu),
    skippedFrames: num(b.skippedFrames),
    at,
  };
}

/** GET http://127.0.0.1:<port>/healthz: the parsed health when it answers 200, else null. Never rejects. */
export function fetchObsHealth(port: number, opts: { timeoutMs?: number; now?: () => number } = {}): Promise<ObsHealth | null> {
  const now = opts.now ?? Date.now;
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: opts.timeoutMs ?? 2000, agent: false, headers: { accept: 'application/json' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        resolve(null);
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => {
        let body: unknown = null;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          body = null; // it answered 200: up, with nothing we can read
        }
        resolve(parseObsHealth(body, new Date(now()).toISOString()));
      });
      res.on('error', () => resolve(null));
      res.on('aborted', () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}
