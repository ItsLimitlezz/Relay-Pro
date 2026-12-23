// The /obs/ proxy (RELAY MAX, lane R2): requests on Relay's port forwarded to CTD OBS Web over
// loopback, as raw HTTP (no body parsing, no buffering): plain requests, Server-Sent Events as they
// come, and WebSockets (the upgrade forwarded, then bytes both ways).
//
// What CTD OBS Web gets: the request as the client sent it, minus hop-by-hop headers (and those the
// client's Connection header names, never an end-to-end one: connectionMayDrop), the client's
// X-Forwarded-*/Forwarded/X-Real-IP/Via and the headers Cloudflare names a visitor in
// (CF-Connecting-IP, True-Client-IP), every x-relaypro-* and x-ctd-* header, Authorization (Relay's
// sign-in is the only one on /obs/), and Relay's session cookie. Plus: Host set to its own loopback
// address; Origin set to its own when it was Relay's; X-Forwarded-For/-Proto/-Host as Relay saw the
// client; X-Forwarded-Prefix: /obs; and a fresh x-relaypro-identity for audience 'ctd-obs'
// (identity.ts), signed for this one request. Nothing is forwarded without one.
// What the client gets: CTD OBS Web's answer as it is, with its own security headers, minus any
// Set-Cookie that names Relay's own session cookie (isRelaySetCookie). When CTD OBS
// is off: 503 obs_disabled. When its child is not running, not reachable or not answering: 502
// obs_unavailable (a page for a browser, JSON for a script).
//
// Where it connects: 127.0.0.1:<the child's web port> and nowhere else, and only while R1's
// supervisor (obs.ts) says its own child is there (state starting or running). Whatever else may
// hold that port while the child is stopped or between restarts never gets a request, or a header
// Relay signed.
//
// Plain requests: a body of at most OBS_MAX_BODY_BYTES, streamed, never buffered; and
// OBS_RESPONSE_TIMEOUT_MS without progress before the answer begins ends the request (408 or 502).
// WebSockets: a GET with no body, authenticated and signed like any request before a byte goes
// upstream; OBS_WS_HANDSHAKE_TIMEOUT_MS for the child to answer; at most OBS_MAX_TUNNELS open at
// once; a tunnel ends when either side closes, when its sender's session or role ends, and when
// Relay closes.

import http, { type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { clientScheme, connectionMayDrop, frameBody, isRelayOrigin, isRelaySetCookie, withoutRelayCookie, type UpstreamTarget } from './proxy.js';

// The Studio's proxy has the same rule for Overlay's answers, so the check is its (proxy.ts).
export { isRelaySetCookie } from './proxy.js';
import { IDENTITY_HEADER, type StudioIdentity } from './identity.js';
import { OBS_PREFIX } from './obs-config.js';
import { PRODUCT_NAMES } from '../../../shared/shell.js';
import { SWITCHER, VIDEO, VIDEO_CAP } from '../../../shared/words.js';

/** What the proxy needs to know of CTD OBS (R1's supervisor, obs.ts): null when it is off. */
export interface ObsWebStatus {
  state: string;
  restarts?: number;
}

/** The longest request target forwarded (it is signed into the identity header, which CTD OBS caps at 4 KiB). */
export const OBS_MAX_URL_BYTES = 2048;
/** The largest request body forwarded: CTD OBS Web is a control surface, not an upload service. */
export const OBS_MAX_BODY_BYTES = 8 * 1024 * 1024;
/**
 * How long a request may make no progress before its answer begins: no byte of its body from the
 * client, and no answer from CTD OBS Web. Then it ends, with 408 if the client had not sent all of
 * its body and with 502 obs_unavailable if the child had it all and said nothing. A child that
 * takes connections and never answers (or a client that never finishes) holds neither a client nor
 * one of the proxy's upstream connections for good. An answer that has begun (an event stream, a
 * download) is not timed. The Studio's proxy has no such limit.
 */
export const OBS_RESPONSE_TIMEOUT_MS = 30_000;
/** How long CTD OBS Web gets to answer a WebSocket upgrade (the 101, or all of its refusal) before the client gets 502. */
export const OBS_WS_HANDSHAKE_TIMEOUT_MS = 10_000;
/**
 * WebSockets open through the proxy at once; one more gets 503 obs_busy. Each is two of Relay's
 * sockets for as long as a tab stays open, so without a limit a signed-in person's pages could use
 * up the file descriptors Relay's own API and its streaming children need.
 */
export const OBS_MAX_TUNNELS = 256;
/** How much of CTD OBS Web's refusal of an upgrade is passed back; the rest is dropped. */
export const OBS_MAX_REFUSAL_BYTES = 64 * 1024;

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
// Who the client is reaches CTD OBS Web in X-Forwarded-For only, as Relay saw it: also not in the
// headers Cloudflare names a visitor in, which any client can send on any of Relay's ports.
const FORWARDING = new Set(['forwarded', 'x-real-ip', 'via', 'cf-connecting-ip', 'cf-connecting-ipv6', 'cf-pseudo-ipv4', 'true-client-ip']);
/** A WebSocket upgrade goes upstream as a GET with no body: these never go with it. */
const BODY_HEADERS = new Set(['content-length', 'expect']);

/** Whether the request says it carries a body: a Content-Length other than 0, or any Transfer-Encoding. */
export function declaresBody(headers: IncomingHttpHeaders): boolean {
  if (headers['transfer-encoding'] !== undefined) return true;
  const length = headers['content-length'];
  return length !== undefined && String(length).trim() !== '0';
}

/** The child's raw header pairs (name, value, …) as lines for an answer written on a socket, without `drop`'s names and Relay's cookie. */
function rawHeaderLines(rawHeaders: readonly string[], drop: (name: string) => boolean = () => false): string[] {
  const lines: string[] = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = rawHeaders[i]!.toLowerCase();
    if (drop(name) || (name === 'set-cookie' && isRelaySetCookie(rawHeaders[i + 1]!))) continue;
    lines.push(`${rawHeaders[i]}: ${rawHeaders[i + 1]}`);
  }
  return lines;
}

/** Whether CTD OBS's own child is there to be asked, by R1's supervisor: starting (spawned, not ready yet) or running. */
export function obsReachable(status: ObsWebStatus): boolean {
  return status.state === 'running' || status.state === 'starting';
}

/** Whether a client's header never reaches CTD OBS Web. */
export function obsStripped(name: string): boolean {
  if (HOP_BY_HOP.has(name) || FORWARDING.has(name) || name.startsWith('x-forwarded-')) return true;
  if (name.startsWith('x-relaypro-') || name.startsWith('x-ctd-')) return true;
  return name === 'authorization' || name === 'host' || name === 'cookie' || name === 'origin';
}

/** The headers CTD OBS Web gets for this request (see the top of this file). `extra`: the identity header. */
export function obsUpstreamHeaders(
  req: Pick<FastifyRequest, 'headers' | 'ip' | 'host' | 'protocol'> & { raw?: IncomingMessage },
  target: UpstreamTarget,
  extra: Record<string, string>,
  opts: { upgrade?: boolean } = {},
): OutgoingHttpHeaders {
  const incoming: IncomingHttpHeaders = req.headers;
  const named = new Set(
    String(incoming.connection ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s && connectionMayDrop(s)),
  );
  const scheme = clientScheme(req);
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || obsStripped(name) || named.has(name)) continue;
    if (opts.upgrade && BODY_HEADERS.has(name)) continue;
    out[name] = value;
  }
  const own = `${target.host}:${target.port}`;
  out.host = own;
  const cookie = withoutRelayCookie(incoming.cookie);
  if (cookie) out.cookie = cookie;
  if (typeof incoming.origin === 'string') out.origin = isRelayOrigin(incoming.origin, scheme, req.host) ? `http://${own}` : incoming.origin;
  out['x-forwarded-for'] = req.ip;
  out['x-forwarded-proto'] = scheme;
  out['x-forwarded-host'] = req.host;
  out['x-forwarded-prefix'] = OBS_PREFIX;
  if (opts.upgrade) {
    out.connection = 'upgrade';
    out.upgrade = 'websocket';
  }
  for (const [name, value] of Object.entries(extra)) out[name.toLowerCase()] = value;
  if (!opts.upgrade) frameBody(incoming, out);
  return out;
}

/**
 * The answer pages in Relay's Night look (brand tokens), inline: the page's CSP allows only inline
 * style. Brand fonts are named first and fall back to the system's (this page loads no font files).
 */
const PAGE_CSS = [
  ':root{color-scheme:dark}',
  "body{margin:0;padding:0 16px;background:#04070c;color:#f2fbff;font:16px/1.5 'Space Grotesk',system-ui,sans-serif}",
  'main{max-width:36rem;margin:4rem auto;padding:24px;background:#08111a;border:1px solid #1a2127;border-top:3px solid;border-image:linear-gradient(90deg,#39e7ff,#f2fbff,#ff00b8) 1}',
  "h1{font:700 1.4rem 'Chakra Petch',system-ui,sans-serif;margin:0 0 8px}",
  "p,summary{color:#8ba3af}a{color:#39e7ff}code{font-family:'Space Mono',monospace}summary{cursor:pointer}",
].join('');

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The proxy exists only in Relay Max: its own pages say so. */
const BRAND = PRODUCT_NAMES.max;

/**
 * Relay's web UI page (the Relay Max one, as http/app.ts serves it), or null when this Relay
 * serves no web UI. Given to the proxy so the two answers a person can do something about are
 * drawn by the web UI itself.
 */
export type OwnPage = () => string | null;
/** The answers the web UI draws itself: video switched off, video not reachable. */
const OWN_PAGE_CODES: ReadonlySet<string> = new Set(['obs_disabled', 'obs_unavailable']);

/** A refusal or error, as a page for a browser loading one, else as Relay's JSON ({ error, code }). */
export interface ObsAnswer {
  status: number;
  code: string;
  error: string;
  /** For the page: a heading. */
  title?: string;
  headers?: OutgoingHttpHeaders;
  extra?: Record<string, unknown>;
}

export function renderAnswer(a: ObsAnswer, asPage: boolean): { headers: OutgoingHttpHeaders; body: string } {
  const common: OutgoingHttpHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...a.headers };
  if (!asPage) {
    return { headers: { ...common, 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ error: a.error, code: a.code, ...a.extra }) };
  }
  const title = escapeHtml(a.title ?? SWITCHER);
  const body = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title.includes(BRAND) ? title : `${title} · ${BRAND}`}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${PAGE_CSS}</style>
</head><body><main><h1>${title}</h1><p>${escapeHtml(a.error)}</p><p><a href="/">Back to ${escapeHtml(BRAND)}</a></p><details><summary>Details</summary><p><small>Code: <code>${escapeHtml(a.code)}</code> (HTTP ${a.status})</small></p></details></main></body></html>
`;
  return {
    headers: { ...common, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'self'" },
    body,
  };
}

/**
 * CTD OBS is off (status null): 503 obs_disabled. It is on, but its child is not running, not
 * reachable or not answering: 502 obs_unavailable (docs/relay-pro/MAX-INTEGRATION.md).
 */
export function unavailableAnswer(status: ObsWebStatus | null): ObsAnswer {
  if (!status) {
    return {
      status: 503,
      code: 'obs_disabled',
      title: `${VIDEO_CAP} is turned off`,
      // No "streaming is not affected" here or below: the engine is what feeds the show it runs.
      error: `${VIDEO_CAP} is turned off on this server, so the ${SWITCHER} is not available. An admin turns it on in Settings.`,
    };
  }
  const state = status.state === 'running' ? 'not answering' : status.state;
  // Stopped (by an admin, or for a configuration error) stays stopped: there is nothing to wait for.
  // `running` here is a child that is there but silent: Relay restarts that one only once nothing
  // of it arrives any more (studio/obs.ts), so "a few seconds" would not be true for it.
  const hint =
    status.state === 'stopped'
      ? 'An admin can start it again.'
      : status.state === 'running'
        ? `Relay restarts it by itself once it sends nothing; an admin can restart ${VIDEO} now.`
        : 'It restarts by itself, so try again in a few seconds.';
  return {
    status: 502,
    code: 'obs_unavailable',
    title: status.state === 'starting' || status.state === 'restarting' ? `${VIDEO_CAP} is starting` : `${VIDEO_CAP} is not running`,
    error: `The ${SWITCHER} can't be reached right now (${VIDEO} is ${state}). ${hint} A show it feeds has no picture until it is back; Relay itself keeps running.`,
    headers: { 'retry-after': '5' },
    extra: { obs: { state: status.state, restarts: status.restarts ?? 0 } },
  };
}

const PROXY_ERROR: ObsAnswer = { status: 500, code: 'obs_proxy', title: 'Internal error', error: 'Internal error' };
const TOO_BUSY: ObsAnswer = { status: 503, code: 'obs_busy', error: `Too many connections to the ${SWITCHER} are open. Close a ${SWITCHER} tab and try again.`, headers: { 'retry-after': '5' } };

/** Write an answer on a raw HTTP response (the request's body, if any, is dropped and the connection closed). */
export function sendHttp(res: http.ServerResponse, a: ObsAnswer, asPage: boolean, ownPage?: OwnPage): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  // Video is off or can't be reached, and a person is loading the page: Relay's web UI answers at
  // this address itself, inside its own header, with the state and what can be done (web/src/
  // pages/SwitcherPage.tsx). The status stays the honest one. The headers Relay's pages always
  // have (its content policy among them) are already on the response and stay.
  const own = asPage && ownPage && OWN_PAGE_CODES.has(a.code) ? ownPage() : null;
  if (own !== null) {
    // Relay's pages can't be framed. At this one address they can, by Relay itself: the Studio has
    // the Switcher in a frame, and video can go away under it. (A browser that says it is loading a
    // frame gets JSON instead, which the Studio reads; an older one gets this page.)
    const policy = res.getHeader('content-security-policy');
    if (typeof policy === 'string') res.setHeader('content-security-policy', policy.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
    if (res.hasHeader('x-frame-options')) res.setHeader('x-frame-options', 'SAMEORIGIN');
    const unread = res.req && !res.req.complete;
    res.writeHead(a.status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...a.headers, 'content-length': Buffer.byteLength(own), ...(unread ? { connection: 'close' } : {}) });
    res.end(own);
    if (unread) res.req.resume();
    return;
  }
  for (const name of res.getHeaderNames()) res.removeHeader(name);
  const { headers, body } = renderAnswer(a, asPage);
  const unread = res.req && !res.req.complete;
  res.writeHead(a.status, { ...headers, 'content-length': Buffer.byteLength(body), ...(unread ? { connection: 'close' } : {}) });
  res.end(body);
  if (unread) res.req.resume();
}

/** Write an answer straight on an upgrade's socket (no HTTP response object exists for it), then close it. */
export function sendSocket(socket: Duplex, a: ObsAnswer): void {
  if (socket.destroyed) return;
  const { headers, body } = renderAnswer(a, false);
  const lines = [`HTTP/1.1 ${a.status} ${http.STATUS_CODES[a.status] ?? 'Error'}`];
  for (const [k, v] of Object.entries({ ...headers, 'content-length': Buffer.byteLength(body), connection: 'close' })) {
    if (v !== undefined) lines.push(`${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
  }
  socket.end(`${lines.join('\r\n')}\r\n\r\n${body}`);
}

export interface ObsProxyOptions {
  target: UpstreamTarget;
  /** CTD OBS's status: null when it is off. */
  status: () => ObsWebStatus | null;
  identity: StudioIdentity;
  log: Pick<Logger, 'warn' | 'debug'>;
  /** How often an open event stream or WebSocket re-checks that its sender may still use CTD OBS (ms). */
  recheckMs?: number;
  maxBodyBytes?: number;
  /** Default OBS_RESPONSE_TIMEOUT_MS. */
  responseTimeoutMs?: number;
  /** Default OBS_WS_HANDSHAKE_TIMEOUT_MS. */
  handshakeTimeoutMs?: number;
  /** Default OBS_MAX_TUNNELS. */
  maxTunnels?: number;
  /** Relay's own page for "video is off" and "video is not running" (sendHttp). */
  ownPage?: OwnPage;
}

export interface ObsForwardOptions {
  asPage: boolean;
  /** False once the person who opened a stream or socket may no longer use CTD OBS (signed out, removed, role changed): it then ends. */
  stillAllowed?: () => boolean;
}

export interface ObsProxy {
  /** Forward a plain (or event-stream) request; `path` is the request target as CTD OBS Web gets it (the /obs prefix stripped). */
  forward(req: FastifyRequest, res: http.ServerResponse, path: string, opts: ObsForwardOptions): void;
  /** Forward a WebSocket upgrade on `socket` (with the bytes already read after its headers, `head`). */
  upgrade(req: FastifyRequest, socket: Duplex, head: Buffer, path: string, opts: Omit<ObsForwardOptions, 'asPage'>): void;
  /** End every open WebSocket and event stream (Relay is closing: its server would otherwise wait for them). */
  endStreams(): void;
  close(): void;
}

export function createObsProxy(opts: ObsProxyOptions): ObsProxy {
  const maxBody = opts.maxBodyBytes ?? OBS_MAX_BODY_BYTES;
  const recheckMs = opts.recheckMs ?? 30_000;
  const responseTimeoutMs = opts.responseTimeoutMs ?? OBS_RESPONSE_TIMEOUT_MS;
  const handshakeTimeoutMs = opts.handshakeTimeoutMs ?? OBS_WS_HANDSHAKE_TIMEOUT_MS;
  const maxTunnels = opts.maxTunnels ?? OBS_MAX_TUNNELS;
  /** What stays open: WebSockets (from the moment their upgrade goes upstream) and event streams. */
  const tunnels = new Set<{ end(): void }>();
  const streams = new Set<{ end(): void }>();
  const endStreams = (): void => {
    for (const open of [...tunnels, ...streams]) open.end();
  };

  /** Ends `end` when `still` turns false; the timer stops when `closed` fires. */
  const watch = (still: (() => boolean) | undefined, end: () => void, closed: { on(e: 'close', f: () => void): unknown }): void => {
    if (!still) return;
    const timer = setInterval(() => {
      if (!still()) {
        clearInterval(timer);
        end();
      }
    }, recheckMs);
    timer.unref();
    closed.on('close', () => clearInterval(timer));
  };

  /**
   * What stands between a request and CTD OBS Web, before anything is connected: the refusal, or
   * the identity header to send. Off: 503. Its child not there (R1's state): 502, with no
   * connection made. No header to give (the key is read before the child's every start, so this
   * is a fault): 500, never a request without one.
   */
  const admit = (req: FastifyRequest, method: string, path: string): ObsAnswer | Record<string, string> => {
    const status = opts.status();
    if (!status) return unavailableAnswer(null);
    if (!obsReachable(status)) return unavailableAnswer(status);
    const identity = opts.identity.headersFor({ user: req.user, authSession: req.authSession, method }, path);
    if (typeof identity[IDENTITY_HEADER] !== 'string' || !identity[IDENTITY_HEADER]) {
      opts.log.warn({ state: status.state }, 'obs proxy: no identity header could be signed; nothing was forwarded');
      return PROXY_ERROR;
    }
    return identity;
  };
  const refused = (a: ObsAnswer | Record<string, string>): a is ObsAnswer => typeof (a as ObsAnswer).status === 'number';

  return {
    forward(req, res, path, fwd) {
      const identity = admit(req, req.method, path);
      if (refused(identity)) return sendHttp(res, identity, fwd.asPage, opts.ownPage);
      const declared = Number(req.headers['content-length'] ?? 0);
      if (Number.isFinite(declared) && declared > maxBody) {
        return sendHttp(res, { status: 413, code: 'too_large', title: 'Too large', error: `A request to the ${SWITCHER} may carry at most ${maxBody} bytes.` }, fwd.asPage, opts.ownPage);
      }
      const headers = obsUpstreamHeaders(req, opts.target, identity);
      // A connection of its own: a kept one can be closed by the child just as it is used again, and
      // the request then fails for nothing. On loopback a new one costs next to nothing.
      const upstream = http.request({ host: opts.target.host, port: opts.target.port, method: req.method, path, headers, agent: false });
      let answered = false;
      // Relay answered this one itself (too large, or out of time): whatever the child does now is dropped.
      let cutOff = false;
      const tooSlow = setTimeout(() => {
        if (answered || cutOff) return;
        cutOff = true;
        const waitingFor = req.raw.complete ? 'CTD OBS Web' : 'the client';
        opts.log.debug({ waitingFor, ms: responseTimeoutMs }, 'obs proxy: a request made no progress in time');
        req.raw.unpipe(upstream);
        upstream.destroy();
        sendHttp(res, req.raw.complete ? unavailableAnswer(opts.status()) : { status: 408, code: 'request_timeout', title: 'Too slow', error: 'The request took too long to arrive.' }, fwd.asPage, opts.ownPage);
      }, responseTimeoutMs);
      tooSlow.unref();
      upstream.on('response', (up) => {
        if (cutOff) return void up.resume();
        answered = true;
        clearTimeout(tooSlow);
        for (const name of res.getHeaderNames()) res.removeHeader(name);
        const out: OutgoingHttpHeaders = {};
        for (const [name, value] of Object.entries(up.headers)) if (value !== undefined && !HOP_BY_HOP.has(name)) out[name] = value;
        const cookies = (up.headers['set-cookie'] ?? []).filter((line) => !isRelaySetCookie(line));
        if (cookies.length) out['set-cookie'] = cookies;
        else delete out['set-cookie'];
        res.writeHead(up.statusCode ?? 502, up.statusMessage, out);
        if (String(up.headers['content-type'] ?? '').startsWith('text/event-stream')) {
          res.socket?.setNoDelay(true);
          res.flushHeaders();
          const stream = {
            end: () => {
              upstream.destroy();
              res.destroy();
            },
          };
          streams.add(stream);
          res.on('close', () => streams.delete(stream));
          watch(fwd.stillAllowed, stream.end, res);
        }
        up.on('error', () => res.destroy());
        up.pipe(res);
      });
      upstream.on('error', (err) => {
        clearTimeout(tooSlow);
        if (cutOff) return;
        if (answered || res.headersSent) return void res.destroy();
        cutOff = true;
        opts.log.debug({ error: err.message }, 'obs proxy: CTD OBS Web not reachable');
        req.raw.unpipe(upstream);
        sendHttp(res, unavailableAnswer(opts.status()), fwd.asPage, opts.ownPage);
      });
      res.on('close', () => {
        clearTimeout(tooSlow);
        if (!res.writableFinished) upstream.destroy();
      });
      // The body streams through, counted: a chunked body past the limit is cut off with a 413.
      let bytes = 0;
      req.raw.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (!answered && !cutOff) tooSlow.refresh(); // the client is still sending: that is progress
        if (bytes > maxBody && !answered && !cutOff) {
          cutOff = true;
          clearTimeout(tooSlow);
          req.raw.unpipe(upstream);
          upstream.destroy();
          sendHttp(res, { status: 413, code: 'too_large', title: 'Too large', error: `A request to the ${SWITCHER} may carry at most ${maxBody} bytes.` }, fwd.asPage, opts.ownPage);
        }
      });
      req.raw.on('error', () => upstream.destroy());
      req.raw.pipe(upstream);
    },

    upgrade(req, socket, head, path, fwd) {
      socket.on('error', () => socket.destroy());
      // A WebSocket is opened with a GET that carries no body. Anything else is not forwarded: it
      // would go upstream as a GET whatever it was, and its "body" as the tunnel's first bytes.
      if (req.method !== 'GET') return sendSocket(socket, { status: 405, code: 'method_not_allowed', error: 'A WebSocket is opened with GET.', headers: { allow: 'GET' } });
      if (declaresBody(req.headers)) return sendSocket(socket, { status: 400, code: 'bad_request', error: 'A WebSocket upgrade carries no body.' });
      // Signed as the child gets it: an upgrade goes upstream as a GET.
      const identity = admit(req, 'GET', path);
      if (refused(identity)) return sendSocket(socket, identity);
      if (tunnels.size >= maxTunnels) return sendSocket(socket, TOO_BUSY);
      const headers = obsUpstreamHeaders(req, opts.target, identity, { upgrade: true });
      // A connection of its own (agent: false, not the shared pool): upgraded, it is the tunnel;
      // refused, it is closed with the answer and never used for another request.
      const upstream = http.request({ host: opts.target.host, port: opts.target.port, method: 'GET', path, headers, agent: false });
      let upSocket: Socket | null = null;
      // The handshake is over once CTD OBS Web upgraded, its refusal was passed back, or Relay gave up on it.
      let settled = false;
      const tunnel = {
        end: () => {
          upstream.destroy();
          upSocket?.destroy();
          socket.destroy();
        },
      };
      tunnels.add(tunnel);
      const giveUp = (why: string): void => {
        if (settled) return;
        settled = true;
        opts.log.debug({ error: why }, 'obs proxy: CTD OBS Web not reachable (websocket)');
        upstream.destroy();
        sendSocket(socket, unavailableAnswer(opts.status()));
      };
      const timer = setTimeout(() => giveUp('no answer to the upgrade in time'), handshakeTimeoutMs);
      timer.unref();
      socket.on('close', () => {
        clearTimeout(timer);
        tunnels.delete(tunnel);
        upstream.destroy();
        upSocket?.destroy();
      });
      upstream.on('upgrade', (up, sock, upHead) => {
        if (settled || socket.destroyed) return void sock.destroy();
        settled = true;
        clearTimeout(timer);
        upSocket = sock;
        const lines = [`HTTP/1.1 ${up.statusCode ?? 101} ${up.statusMessage ?? 'Switching Protocols'}`, ...rawHeaderLines(up.rawHeaders)];
        socket.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (upHead.length) socket.write(upHead);
        if (head.length) sock.write(head);
        // A peer that vanished without closing (a laptop asleep, a dropped network) is found by TCP keep-alive.
        sock.setKeepAlive(true, 30_000);
        (socket as Partial<Socket>).setKeepAlive?.(true, 30_000);
        sock.on('error', () => socket.destroy());
        sock.on('close', () => socket.destroy());
        sock.pipe(socket);
        socket.pipe(sock);
        watch(fwd.stillAllowed, tunnel.end, socket);
      });
      // CTD OBS Web answered without upgrading: its answer goes back as it is (what fits in
      // OBS_MAX_REFUSAL_BYTES of it, and in the handshake's time), then both connections close.
      upstream.on('response', (up) => {
        if (settled) return void up.destroy();
        const lines = [`HTTP/1.1 ${up.statusCode ?? 502} ${up.statusMessage ?? ''}`, ...rawHeaderLines(up.rawHeaders, (name) => HOP_BY_HOP.has(name) || name === 'content-length')];
        const chunks: Buffer[] = [];
        let size = 0;
        const pass = (): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const body = Buffer.concat(chunks);
          lines.push(`content-length: ${body.length}`, 'connection: close');
          socket.end(Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`), body]));
          upstream.destroy();
        };
        up.on('data', (c: Buffer) => {
          const room = OBS_MAX_REFUSAL_BYTES - size;
          chunks.push(c.length > room ? c.subarray(0, room) : c);
          size += Math.min(c.length, room);
          if (size >= OBS_MAX_REFUSAL_BYTES) pass();
        });
        up.on('end', pass);
        up.on('error', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.destroy();
        });
      });
      upstream.on('error', (err) => giveUp(err.message));
      upstream.end();
    },

    endStreams,

    close() {
      endStreams();
    },
  };
}
