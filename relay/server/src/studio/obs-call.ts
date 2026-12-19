// Relay Max: one call from Relay itself to the video engine's own server (CTD OBS Web), over
// loopback, for a signed-in person. The same signed identity as the /obs/ proxy sends (it names
// the method and the exact path, so it is good for this one request), on the same port. Used by
// the parts of Relay's UI that hold what the engine knows: its log (Settings › Health and logs),
// and later its video settings, Record and the recordings.
//
// Never a path from the outside: callers pass a path they wrote themselves.

import http from 'node:http';
import type { FastifyRequest } from 'fastify';
import { VIDEO_CAP } from '../../../shared/words.js';
import { IDENTITY_HEADER } from './identity.js';
import type { Obs } from './obs.js';

/** The whole call, connecting included, takes no longer than this. */
export const OBS_CALL_TIMEOUT_MS = 5000;
/** The most Relay reads of one answer. */
export const OBS_CALL_MAX_BYTES = 4 * 1024 * 1024;

export interface ObsCallResult {
  /** The engine's HTTP status, or null when it could not be asked (off, not running, no answer in time, too long an answer). */
  status: number | null;
  contentType: string;
  body: string;
  /** Why there is no usable answer, in words for a person; null when there is one. */
  problem: string | null;
}

const failed = (problem: string): ObsCallResult => ({ status: null, contentType: '', body: '', problem });

export interface ObsCallOptions {
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
}

/** Whoever is signed in on `req` asks the engine `method path`. Never rejects. */
export function obsCall(obs: Obs | null, req: Pick<FastifyRequest, 'user' | 'authSession' | 'ip' | 'protocol' | 'host'>, method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, opts: ObsCallOptions = {}): Promise<ObsCallResult> {
  if (!obs) return Promise.resolve(failed('This server has no video engine.'));
  const status = obs.status();
  if (!status.enabled) return Promise.resolve(failed(`${VIDEO_CAP} is switched off.`));
  if (status.state !== 'running' && status.state !== 'starting') return Promise.resolve(failed(`${VIDEO_CAP} is not running.`));
  const identity = obs.identity.headersFor({ user: req.user, authSession: req.authSession, method }, path);
  if (typeof identity[IDENTITY_HEADER] !== 'string' || !identity[IDENTITY_HEADER]) return Promise.resolve(failed('Relay could not sign the request.'));
  const timeoutMs = opts.timeoutMs ?? OBS_CALL_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? OBS_CALL_MAX_BYTES;
  return new Promise((resolve) => {
    let settled = false;
    let request: http.ClientRequest | null = null;
    const finish = (result: ObsCallResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      request?.destroy();
      resolve(result);
    };
    const deadline = setTimeout(() => finish(failed(`${VIDEO_CAP} did not answer in time.`)), timeoutMs);
    deadline.unref();
    try {
      const body = opts.body;
      request = http.request(
        {
          host: '127.0.0.1',
          port: obs.config.webPort,
          method,
          path,
          agent: false,
          timeout: timeoutMs,
          headers: {
            accept: 'application/json, text/plain',
            // As the /obs/ proxy says them: who asked, as Relay saw it, and that this came through Relay.
            'x-forwarded-for': req.ip,
            'x-forwarded-proto': req.protocol,
            'x-forwarded-host': req.host,
            'x-forwarded-prefix': '/obs',
            ...identity,
            ...(body !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > maxBytes) finish(failed(`${VIDEO_CAP} answered with more than Relay reads.`));
            else chunks.push(c);
          });
          res.on('end', () => finish({ status: res.statusCode ?? 0, contentType: String(res.headers['content-type'] ?? ''), body: Buffer.concat(chunks).toString('utf8'), problem: null }));
          res.on('error', () => finish(failed(`${VIDEO_CAP} stopped answering.`)));
          res.on('aborted', () => finish(failed(`${VIDEO_CAP} stopped answering.`)));
        },
      );
      request.on('timeout', () => finish(failed(`${VIDEO_CAP} did not answer in time.`)));
      request.on('error', () => finish(failed(`${VIDEO_CAP} can't be reached right now.`)));
      request.end(body);
    } catch {
      finish(failed(`${VIDEO_CAP} can't be reached right now.`));
    }
  });
}

/** The words of a refusal the engine sent as `{ "error": "…" }`, or null. Kept short: it is shown to a person. */
export function obsCallError(result: ObsCallResult): string | null {
  if (result.problem) return result.problem;
  if (result.status !== null && result.status >= 200 && result.status < 300) return null;
  try {
    const parsed: unknown = JSON.parse(result.body);
    const error = parsed && typeof parsed === 'object' ? (parsed as { error?: unknown }).error : null;
    if (typeof error === 'string' && error.trim()) return error.trim().slice(0, 300);
  } catch {
    /* not JSON: the status says it */
  }
  return `${VIDEO_CAP} answered ${result.status}.`;
}
