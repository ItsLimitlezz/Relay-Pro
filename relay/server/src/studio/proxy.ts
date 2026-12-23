// The Studio proxy: requests on Relay's port forwarded to Overlay over loopback, as raw HTTP (no
// body parsing, no buffering), so uploads stream through and Server-Sent Events arrive as sent.
//
// What Overlay gets: the request as the client sent it, minus hop-by-hop headers (those its
// Connection header names too, but never an end-to-end one: connectionMayDrop), any
// X-Forwarded-*/Forwarded from the client, every x-relaypro-* and every x-skp-* except the two
// Overlay's own clients send (x-skp-csrf, x-skp-filename), and Relay's session cookie (Relay's,
// not Overlay's business). Plus: Host set to Overlay's own address (Overlay answers only to its
// own names); Origin set to Overlay's own when it was Relay's own (same-origin), else left as it
// was so Overlay refuses it; X-Forwarded-For/-Proto/-Host as Relay saw the client, https through
// the Cloudflare tunnel (cloudflared speaks plain HTTP to Relay's tunnel listener) (Overlay trusts
// them from loopback: SKP_TRUST_PROXY); X-Forwarded-Prefix for /studio; then
// studioRequestHeaders() (identity.ts): Relay's signed identity header on /studio/ (Relay Pro §2).
// What the client gets: Overlay's answer as it is, with its own security headers instead of Relay's,
// minus any Set-Cookie that names Relay's own session cookie (isRelaySetCookie). Overlay's own
// cookies (skp_session, __Host-skp_session, anything else it sets) pass as they are.

import http, { type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { SESSION_COOKIE } from '../../../shared/api.js';
import { studioRequestHeaders, type StudioIdentity, type StudioTokenCaller } from './identity.js';
import { isRelayOnlyPath } from './people.js';
import { isTunnelRequest } from '../tunnel/trust.js';
import type { StudioStatus } from './supervisor.js';
import { PROBLEM_TYPE } from '../api/http.js';
import { studioUnavailablePage, type StudioUnavailable } from './unavailable-page.js';
import { wordsAreMax } from '../../../shared/words.js';

/** x-skp-* headers that Overlay's own clients send (its admin UI, the skp CLI); every other is stripped. */
export const CLIENT_SKP_HEADERS: ReadonlySet<string> = new Set(['x-skp-csrf', 'x-skp-filename']);

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const FORWARDING = new Set(['forwarded', 'x-real-ip', 'via']);

function stripped(name: string): boolean {
  if (HOP_BY_HOP.has(name) || FORWARDING.has(name) || name.startsWith('x-forwarded-')) return true;
  if (name.startsWith('x-relaypro-')) return true;
  return name.startsWith('x-skp-') && !CLIENT_SKP_HEADERS.has(name);
}

/**
 * Headers a client's `Connection` header may never name: what Relay decided on (Authorization, the
 * session cookie), what it sets itself, and what Overlay reads end to end. Stripping one after
 * Relay's sign-in check would let Overlay see a different request from the one Relay allowed (a
 * `Connection: authorization` turning a token request into a cookie one).
 */
const END_TO_END = new Set(['authorization', 'cookie', 'host', 'origin', 'referer', 'accept', 'user-agent', 'last-event-id', 'range']);
const END_TO_END_PREFIXES = ['content-', 'if-', 'x-skp-', 'x-relaypro-', 'x-forwarded-', 'sec-'];

/** Whether a header named in the client's `Connection` header is dropped as hop-by-hop. */
export function connectionMayDrop(name: string): boolean {
  return !END_TO_END.has(name) && !END_TO_END_PREFIXES.some((p) => name.startsWith(p));
}

/** The scheme the client used: https through the Cloudflare tunnel (cloudflared speaks plain HTTP to Relay's tunnel listener). */
export function clientScheme(req: Pick<FastifyRequest, 'protocol'> & { raw?: IncomingMessage }): string {
  return isTunnelRequest(req.raw) ? 'https' : req.protocol;
}

function withoutDefaultPort(host: string, scheme: string): string {
  const h = host.toLowerCase();
  if (scheme === 'https' && h.endsWith(':443')) return h.slice(0, -4);
  if (scheme === 'http' && h.endsWith(':80')) return h.slice(0, -3);
  return h;
}

/** Whether `origin` is Relay's own as the client reached it (scheme and host, a default port or not; as originMatchesHost in http/auth-plugin.ts). */
export function isRelayOrigin(origin: string, scheme: string, host: string | undefined): boolean {
  if (!host || origin === 'null') return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== `${scheme}:`) return false;
  return withoutDefaultPort(url.host, scheme) === withoutDefaultPort(host, scheme);
}

/** The Cookie header without Relay's session cookie; undefined when nothing is left. */
export function withoutRelayCookie(cookie: string | string[] | undefined): string | undefined {
  if (cookie === undefined) return undefined;
  const pairs = (Array.isArray(cookie) ? cookie.join('; ') : cookie)
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p && p.split('=')[0]!.trim() !== SESSION_COOKIE);
  return pairs.length ? pairs.join('; ') : undefined;
}

/**
 * Whether a Set-Cookie line from a child (Overlay here, CTD OBS Web in obs-proxy.ts) names Relay's
 * own session cookie. Both are served on Relay's origin, so a cookie one of them sets is a cookie
 * of Relay's: a child with a bug (or one taken over) could otherwise sign a person out, or put
 * their browser in a session of its choosing. The name is read as a browser reads it (up to the
 * first "=", spaces trimmed), and a cookie with no name whose value begins with the name counts
 * too: browsers send that one back as "name=…".
 */
export function isRelaySetCookie(line: string): boolean {
  const pair = line.split(';')[0]!;
  const eq = pair.indexOf('=');
  const name = eq < 0 ? '' : pair.slice(0, eq).trim();
  if (name) return name === SESSION_COOKIE;
  return (eq < 0 ? pair : pair.slice(eq + 1)).split('=')[0]!.trim() === SESSION_COOKIE;
}

export interface UpstreamTarget {
  host: string;
  port: number;
}

/** The headers Overlay gets for this request (see the top of this file). */
export function upstreamHeaders(
  req: Pick<FastifyRequest, 'headers' | 'ip' | 'host' | 'protocol'> & { raw?: IncomingMessage },
  target: UpstreamTarget,
  prefix: string | null,
  extra: Record<string, string> = {},
): OutgoingHttpHeaders {
  const incoming: IncomingHttpHeaders = req.headers;
  // Headers the client's Connection header names are hop-by-hop too, but never an end-to-end one
  // (connectionMayDrop): Overlay gets the request Relay's sign-in check saw.
  const named = new Set(
    String(incoming.connection ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s && connectionMayDrop(s)),
  );
  const scheme = clientScheme(req);
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || stripped(name) || named.has(name) || name === 'host' || name === 'cookie' || name === 'origin') continue;
    out[name] = value;
  }
  const own = `${target.host}:${target.port}`;
  out.host = own;
  const cookie = withoutRelayCookie(incoming.cookie);
  if (cookie) out.cookie = cookie;
  const origin = incoming.origin;
  if (typeof origin === 'string') out.origin = isRelayOrigin(origin, scheme, req.host) ? `http://${own}` : origin;
  out['x-forwarded-for'] = req.ip;
  out['x-forwarded-proto'] = scheme;
  out['x-forwarded-host'] = req.host;
  if (prefix) out['x-forwarded-prefix'] = prefix;
  for (const [name, value] of Object.entries(extra)) out[name.toLowerCase()] = value;
  frameBody(incoming, out);
  return out;
}

/**
 * A chunked body stays chunked upstream. The client's Transfer-Encoding is its own connection's and
 * isn't passed on, but for GET, HEAD, DELETE and OPTIONS Node's client adds none itself: it would
 * write the body bare, and the child would read it as another request on the connection, one that
 * Relay never checked. (A body with a Content-Length keeps it, and has exactly that many bytes.)
 */
export function frameBody(incoming: IncomingHttpHeaders, out: OutgoingHttpHeaders): void {
  if (incoming['transfer-encoding'] === undefined) return;
  delete out['content-length'];
  out['transfer-encoding'] = 'chunked';
}

/**
 * An answer that goes out before the request's body has all arrived closes the connection: the
 * rest of the body is dropped, and Node would otherwise keep the connection busy (and Relay's
 * shutdown waiting on it).
 */
function closeIfUnread(res: http.ServerResponse): OutgoingHttpHeaders {
  return res.req && !res.req.complete ? { connection: 'close' } : {};
}

/** A JSON error the way Relay answers ({ error, code }), written on the raw response. */
function sendRaw(res: http.ServerResponse, status: number, body: Record<string, unknown>, headers: OutgoingHttpHeaders = {}): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  for (const name of res.getHeaderNames()) res.removeHeader(name);
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(text), ...closeIfUnread(res), ...headers });
  res.end(text);
}

/**
 * A browser loading a page of the Studio itself (under `prefix`): not a script's request, and not
 * an overlay page at Relay's root, which OBS loads as a document and would put on air.
 */
function isStudioPageLoad(req: IncomingMessage, prefix: string | null): boolean {
  if (!prefix || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  const dest = req.headers['sec-fetch-dest'];
  if (typeof dest === 'string') return dest === 'document';
  return String(req.headers.accept ?? '').includes('text/html');
}

/** The same answer for a person: a page in Relay Pro's name with a way back (unavailable-page.ts). */
function sendUnavailablePage(res: http.ServerResponse, status: number, why: StudioUnavailable, brand?: string): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  for (const name of res.getHeaderNames()) res.removeHeader(name);
  const { html, headers } = studioUnavailablePage(why, brand);
  res.writeHead(status, { ...headers, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(html), ...closeIfUnread(res) });
  res.end(html);
}

export interface StudioProxyOptions {
  target: UpstreamTarget;
  /** The supervisor's status, for the error when Overlay can't be reached; null when the Studio is off. */
  status: () => StudioStatus | null;
  log: Pick<Logger, 'warn' | 'debug'>;
  /** Relay Pro §2: signs who is asking on /studio/ (identity.ts); null adds nothing. */
  identity?: StudioIdentity | null;
  /** How often an open event stream re-checks that its sender is still signed in (ms). */
  recheckMs?: number;
  /** The product's name on this server, for the page a person gets when the Studio can't be reached (default: Relay Pro). */
  brand?: string;
}

export interface ForwardOptions {
  /** For an event stream: false once the person who opened it is no longer signed in (logout, expiry, removed); the stream then ends. */
  stillAllowed?: () => boolean;
  /**
   * A Relay API token's request (api/v1-studio.ts), already checked: Overlay is told of the token by
   * the signed header, never given its secret. What a browser adds by itself (cookies, Origin) stays
   * behind: the token alone says who is asking.
   */
  token?: StudioTokenCaller;
  /** Headers for the answer, in place of Overlay's own of those names. */
  answerHeaders?: Record<string, string>;
}

export interface StudioProxy {
  /** Forward this request to Overlay at `path` (with its query). `prefix`: the path Relay serves it under (/studio), or null. */
  forward(req: FastifyRequest, reply: FastifyReply, path: string, prefix: string | null, opts?: ForwardOptions): void;
  /** Answer without forwarding (redirects, refusals). */
  answer(reply: FastifyReply, status: number, body: Record<string, unknown> | null, headers?: OutgoingHttpHeaders): void;
  close(): void;
}

export function createStudioProxy(opts: StudioProxyOptions): StudioProxy {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });

  // `page`: a person's browser loading a page of the Studio (isStudioPageLoad) gets the answer as
  // a page; everything else (scripts, the API's clients, overlays in OBS) the JSON it always got.
  // `api`: a request on Relay's own API (a Relay token), whose errors are problem documents.
  const unavailable = (res: http.ServerResponse, page: boolean, api = false): void => {
    const status = opts.status();
    const max = wordsAreMax();
    const off = max ? 'Overlays are turned off on this server (STUDIO=off).' : 'The Studio is turned off on this server (STUDIO=off).';
    // Why it can't be reached goes in brackets, when there is something to say.
    const down = (why = ''): string =>
      max
        ? `Overlays can't be reached right now${why}. Streaming is not affected; they restart by themselves, so try again shortly.`
        : `The Studio can't be reached right now${why}. Streaming is not affected; it restarts by itself, so try again shortly.`;
    if (api) {
      const detail = status ? down() : off;
      sendRaw(res, 503, { type: PROBLEM_TYPE, title: 'Temporarily unavailable', status: 503, code: 'unavailable', detail }, { 'content-type': 'application/problem+json', ...(status ? { 'retry-after': '5' } : {}), 'access-control-allow-origin': '*' });
      return;
    }
    if (!status) {
      if (page) sendUnavailablePage(res, 503, 'off', opts.brand);
      else sendRaw(res, 503, { error: off, code: 'studio_disabled' });
      return;
    }
    if (page) {
      sendUnavailablePage(res, 502, 'down', opts.brand);
      return;
    }
    const state = status.state === 'running' ? 'not answering' : status.state;
    sendRaw(res, 502, {
      error: down(` (${state})`),
      code: 'studio_unavailable',
      studio: { state: status.state, restarts: status.restarts },
    });
  };

  return {
    answer(reply, status, body, headers = {}) {
      reply.hijack();
      const res = reply.raw;
      if (body) sendRaw(res, status, body, headers);
      else {
        for (const name of res.getHeaderNames()) res.removeHeader(name);
        res.writeHead(status, { 'cache-control': 'no-store', 'content-length': 0, ...closeIfUnread(res), ...headers });
        res.end();
      }
    },

    forward(req, reply, path, prefix, fwd = {}) {
      reply.hijack();
      const res = reply.raw;
      const page = !fwd.token && isStudioPageLoad(req.raw, prefix);
      // Overlay's routes for Relay itself (/api/v1/relay/…: its list of users, people.ts) are
      // nobody else's: not a signed-in person's, not a token's. Overlay refuses them from a proxy
      // anyway; here they don't exist.
      if (isRelayOnlyPath(path)) {
        req.raw.resume();
        if (fwd.token) sendRaw(res, 404, { type: 'about:blank', title: 'Not found', status: 404, code: 'not_found', detail: 'There is nothing at this address.' }, { 'content-type': 'application/problem+json', 'access-control-allow-origin': '*' });
        else sendRaw(res, 404, { error: 'Not found', code: 'not_found' });
        return;
      }
      if (!opts.status()) {
        req.raw.resume();
        unavailable(res, page, fwd.token !== undefined);
        return;
      }
      // Overlay closes a connection that has been idle for 5 s, and a request can be written just as
      // it does: the connection breaks with nothing answered. A read is then sent once more. A
      // change can't be (Overlay may have made it), so it never goes over a connection kept from
      // before: it gets its own, which on loopback costs nothing.
      const read = (req.method === 'GET' || req.method === 'HEAD') && req.headers['content-length'] === undefined && req.headers['transfer-encoding'] === undefined;
      let current: http.ClientRequest | undefined;
      const send = (again: boolean): void => {
        let headers: OutgoingHttpHeaders;
        try {
          const { token } = fwd;
          const identity = token ? (opts.identity?.headersForToken?.(token, req.method, path) ?? {}) : studioRequestHeaders(opts.identity ?? null, req, path, prefix);
          headers = upstreamHeaders(req, opts.target, prefix, identity);
          if (token) for (const name of ['authorization', 'cookie', 'origin', 'referer', 'x-skp-csrf']) delete headers[name];
        } catch (err) {
          opts.log.warn({ error: err instanceof Error ? err.message : String(err) }, 'studio proxy: could not build the request');
          req.raw.resume();
          sendRaw(res, 500, { error: 'Internal error', code: 'studio_proxy' });
          return;
        }
        const upstream = http.request({ host: opts.target.host, port: opts.target.port, method: req.method, path, headers, agent: read && !again ? agent : false });
        current = upstream;
        let answered = false;
        upstream.on('response', (up) => {
          answered = true;
          // Overlay's answer as it is: its own security headers (CSP, CORS for overlay pages), not
          // the ones Relay's helmet put on the raw response for Relay's own pages.
          for (const name of res.getHeaderNames()) res.removeHeader(name);
          const out: OutgoingHttpHeaders = {};
          for (const [name, value] of Object.entries(up.headers)) {
            if (value !== undefined && !HOP_BY_HOP.has(name)) out[name] = value;
          }
          // Relay's session cookie is Relay's to set and to clear, never Overlay's (isRelaySetCookie).
          const cookies = (up.headers['set-cookie'] ?? []).filter((line) => !isRelaySetCookie(line));
          if (cookies.length) out['set-cookie'] = cookies;
          else delete out['set-cookie'];
          if (fwd.answerHeaders) Object.assign(out, fwd.answerHeaders);
          // Overlay's own count of a token's requests; the limit that holds is Relay's, over all of the API.
          // And no cookies on this API, from either half.
          if (fwd.token) for (const name of Object.keys(out)) if (name.startsWith('ratelimit') || name === 'set-cookie' || name === 'access-control-allow-credentials') delete out[name];
          res.writeHead(up.statusCode ?? 502, up.statusMessage, { ...out, ...closeIfUnread(res) });
          // Server-Sent Events: headers now, each event as it comes.
          if (String(up.headers['content-type'] ?? '').startsWith('text/event-stream')) {
            res.socket?.setNoDelay(true);
            res.flushHeaders();
            // Overlay checked the identity once, when the stream opened: Relay ends it when the
            // person signs out of Relay (or is removed), as Overlay does for its own sessions.
            const still = fwd.stillAllowed;
            if (still) {
              const timer = setInterval(() => {
                if (!still()) {
                  clearInterval(timer);
                  upstream.destroy();
                  res.destroy();
                }
              }, opts.recheckMs ?? 30_000);
              timer.unref();
              res.on('close', () => clearInterval(timer));
            }
          }
          up.on('error', () => res.destroy());
          up.pipe(res);
        });
        upstream.on('error', (err) => {
          if (answered || res.headersSent) {
            res.destroy();
            return;
          }
          if (read && !again && upstream.reusedSocket && !res.destroyed) {
            send(true);
            return;
          }
          opts.log.debug({ error: err.message }, 'studio proxy: Overlay not reachable');
          // Read and drop the rest of the body, so the answer arrives and the connection stays usable.
          req.raw.unpipe(upstream);
          req.raw.resume();
          unavailable(res, page, fwd.token !== undefined);
        });
        // A read has no body: its end is said here, so that it can be sent again.
        if (read) upstream.end();
        else req.raw.pipe(upstream);
      };
      // The client went away (a closed tab ends its event stream): end the upstream request too.
      res.on('close', () => {
        if (!res.writableFinished) current?.destroy();
      });
      req.raw.on('error', () => current?.destroy());
      if (read) req.raw.resume();
      send(false);
    },

    close() {
      agent.destroy();
    },
  };
}
