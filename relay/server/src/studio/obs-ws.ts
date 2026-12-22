// Relay Max: a few obs-websocket requests from Relay itself to the video engine on this server,
// over loopback, for something Relay does in the engine in its own name (an overlay put into a
// scene: studio/video-overlays.ts). The engine's own web server has no route for scenes and
// sources (studio/obs-call.ts reaches that one), so this is the engine's obs-websocket, the same
// link phones are routed to (api/obs-local.ts), with the same rules:
//
// - only while the engine's state is `running`, read right before the dial;
// - loopback and nowhere else (assertLoopback), on the port the supervisor gave the engine;
// - never without the password, read from the supervisor's file for each connection. It is held
//   for that one connection, and is never logged or put in an error.
//
// A phone's requests are screened (api/obs-local-requests.ts) because a token holder writes them.
// These are not: every request sent here is written in Relay's own code, and nothing a browser
// sent is ever a request type, a setting, a path or an address in one.
//
// One connection per call, closed when the work is done. The Studio's page needs what the engine
// says by itself (a scene changed, how loud a source is), so its one connection stays open while
// someone looks at it (`hold` and `events`; studio/desk-link.ts). Errors carry Relay's own words only: the
// engine's `comment` can quote names and settings, so it is never passed on.

import WebSocket, { type RawData } from 'ws';
import { VIDEO_CAP } from '../../../shared/words.js';
import { assertLoopback, LOCAL_OBS_HOST } from '../api/obs-local.js';
import { OBS_SUBPROTOCOL, obsAuthString, obsUrl } from '../api/obs-relay.js';
import type { Obs } from './obs.js';

/** The whole of one call (connect, sign in, every request) takes no longer than this. */
export const OBS_WS_TIMEOUT_MS = 8000;
/** The most Relay reads in one message of the engine. */
const OBS_WS_MAX_PAYLOAD = 4 * 1024 * 1024;

const OP = { hello: 0, identify: 1, identified: 2, event: 5, request: 6, requestResponse: 7 } as const;

/** obs-websocket's RequestStatus codes this code tells apart. */
export const OBS_STATUS = { notReady: 207, notFound: 600, alreadyExists: 601 } as const;

/** The engine could not be asked at all: it is not running, or its link did not work. Words for a person. */
export class ObsWsUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ObsWsUnavailable';
  }
}

/** The engine answered a request with "no". Its code and Relay's own name for the request: never the engine's comment. */
export class ObsWsRefused extends Error {
  constructor(
    readonly requestType: string,
    readonly code: number,
  ) {
    super(`${VIDEO_CAP} refused ${requestType} (${code}).`);
    this.name = 'ObsWsRefused';
  }
}

/** One request; resolves with its `responseData` (an empty object when it has none). */
export type ObsAsk = (requestType: string, requestData?: Record<string, unknown>) => Promise<Record<string, unknown>>;

function text(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

export interface ObsWsOptions {
  timeoutMs?: number;
  /** What the engine should say by itself (obs-websocket's EventSubscription bits), and who hears it. */
  events?: { subscriptions: number; on: (eventType: string, eventData: Record<string, unknown>) => void };
  /**
   * The time is for connecting and signing in only: `work` keeps the connection for as long as it
   * runs, sets its own time for what it asks, and ends when `closed` (its second argument) resolves.
   */
  hold?: boolean;
}

/**
 * Opens the engine's obs-websocket, signs in, and runs `work` with a function that sends one
 * request at a time. The connection is closed when `work` settles or the time is up. Throws
 * ObsWsUnavailable when the engine can't be asked and ObsWsRefused when it says no to a request.
 */
export async function withObsWs<T>(obs: Pick<Obs, 'status' | 'config' | 'wsPassword'>, work: (ask: ObsAsk, closed: Promise<void>) => Promise<T>, opts: ObsWsOptions = {}): Promise<T> {
  const status = obs.status();
  if (!status.enabled) throw new ObsWsUnavailable(`${VIDEO_CAP} is switched off.`);
  if (status.state !== 'running') throw new ObsWsUnavailable(status.state === 'starting' ? `${VIDEO_CAP} is starting. Try again in a moment.` : `${VIDEO_CAP} is not running.`);
  const password = obs.wsPassword();
  if (!password) throw new ObsWsUnavailable(`${VIDEO_CAP} is not ready yet. Try again in a moment.`);
  const target = { host: LOCAL_OBS_HOST, port: obs.config.wsPort };
  assertLoopback(target);
  const timeoutMs = opts.timeoutMs ?? OBS_WS_TIMEOUT_MS;
  const unreachable = (): ObsWsUnavailable => new ObsWsUnavailable(`${VIDEO_CAP} can't be reached right now.`);

  const socket = new WebSocket(obsUrl(target), OBS_SUBPROTOCOL, { handshakeTimeout: timeoutMs, maxPayload: OBS_WS_MAX_PAYLOAD, perMessageDeflate: false });
  socket.on('error', () => {}); // an error is followed by 'close', which is what ends the call
  let failed: Error | null = null;
  let identified: (() => void) | null = null;
  const waiting = new Map<string, { requestType: string; resolve: (data: Record<string, unknown>) => void; reject: (err: Error) => void }>();
  let onFail: ((err: Error) => void) | null = null;
  let onClosed = (): void => {};
  const closed = new Promise<void>((resolve) => (onClosed = resolve));
  const fail = (err: Error): void => {
    if (failed) return;
    failed = err;
    for (const w of waiting.values()) w.reject(err);
    waiting.clear();
    onFail?.(err);
    onClosed();
    socket.terminate();
  };
  const deadline = setTimeout(() => fail(new ObsWsUnavailable(`${VIDEO_CAP} did not answer in time.`)), timeoutMs);
  deadline.unref();
  socket.on('close', (code) => fail(code === 4009 ? new ObsWsUnavailable(`${VIDEO_CAP} is not ready yet. Try again in a moment.`) : unreachable()));
  socket.on('message', (data) => {
    let msg: unknown;
    try {
      msg = JSON.parse(text(data));
    } catch {
      return fail(unreachable());
    }
    if (!isObject(msg) || !isObject(msg.d)) return;
    const d = msg.d;
    if (msg.op === OP.hello) {
      const auth = isObject(d.authentication) ? d.authentication : null;
      const identify: Record<string, unknown> = { rpcVersion: 1, eventSubscriptions: opts.events?.subscriptions ?? 0 };
      if (auth) identify.authentication = obsAuthString(password, String(auth.salt ?? ''), String(auth.challenge ?? ''));
      socket.send(JSON.stringify({ op: OP.identify, d: identify }));
    } else if (msg.op === OP.identified) {
      identified?.();
    } else if (msg.op === OP.event) {
      if (typeof d.eventType === 'string') opts.events?.on(d.eventType, isObject(d.eventData) ? d.eventData : {});
    } else if (msg.op === OP.requestResponse && typeof d.requestId === 'string') {
      const w = waiting.get(d.requestId);
      if (!w) return;
      waiting.delete(d.requestId);
      const answer = isObject(d.requestStatus) ? d.requestStatus : {};
      if (answer.result === true) w.resolve(isObject(d.responseData) ? d.responseData : {});
      else w.reject(new ObsWsRefused(w.requestType, typeof answer.code === 'number' ? answer.code : 0));
    }
  });

  let n = 0;
  const ask: ObsAsk = (requestType, requestData) =>
    new Promise((resolve, reject) => {
      if (failed) return reject(failed);
      const requestId = `relay-${++n}`;
      waiting.set(requestId, { requestType, resolve, reject });
      socket.send(JSON.stringify({ op: OP.request, d: { requestType, requestId, ...(requestData ? { requestData } : {}) } }), (err) => {
        if (err) fail(unreachable());
      });
    });

  try {
    await new Promise<void>((resolve, reject) => {
      if (failed) return reject(failed);
      identified = resolve;
      onFail = reject;
    });
    onFail = null;
    if (opts.hold) clearTimeout(deadline);
    return await work(ask, closed);
  } finally {
    clearTimeout(deadline);
    failed ??= new ObsWsUnavailable('closed'); // nothing more is asked on this connection
    if (socket.readyState === WebSocket.OPEN) socket.close(1000);
    else socket.terminate();
  }
}
