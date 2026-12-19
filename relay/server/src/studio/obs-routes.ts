// /obs/ on Relay's port: CTD OBS Web (RELAY MAX, lane R2), forwarded by obs-proxy.ts to its
// loopback port with the /obs prefix stripped, as for /studio/ (docs/relay-pro/MAX-INTEGRATION.md):
// /obs/x reaches it as /x with X-Forwarded-Prefix: /obs, and the identity names /x. Registered from each route's
// onRequest hook, after Relay's own (helmet, the session), so Fastify never parses a body; a
// WebSocket upgrade arrives here too (@fastify/websocket routes it through Fastify) and is forwarded
// on its socket.
//
// Who may use it, decided here and nowhere else (docs/relay-pro/SIGN-IN.md → CTD OBS):
// - Signed out: a page load goes to Relay's sign-in (/login?next=/obs/…), anything else gets 401.
//   There is no token way in: Authorization is never forwarded.
// - Signed in, admin → CTD OBS admin; operator → CTD OBS operator; any other role (a viewer, if Relay
//   ever has one) → 403. CTD OBS drives what goes on air.
// - A request that changes something (not GET/HEAD/OPTIONS), and every WebSocket, must come from
//   Relay's own page: a foreign Origin, or Sec-Fetch-Site: cross-site, gets 403. (Relay's session
//   cookie is SameSite=Strict as well; CTD OBS can also derive a CSRF token from the signed sid.)
// - The path: dot segments resolved, and it must stay under /obs/ (else 404); an encoded slash,
//   backslash or NUL, or an empty segment (//), which a server could read as a different path from
//   the one Relay checked, gets 400; a target over OBS_MAX_URL_BYTES gets 414; a body over the limit 413.
// - CTD OBS off or not installed: 503 obs_disabled. On, but its child not running or not answering:
//   502 obs_unavailable (a page for a browser, JSON for a script).

import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { SESSION_RECHECK_MS, sessionRevalidator } from '../http/auth-plugin.js';
import type { RouteOptions } from '../http/guards.js';
import { obsRoleOf } from './identity.js';
import { createObsProxy, OBS_MAX_URL_BYTES, sendHttp, sendSocket, unavailableAnswer, type ObsAnswer, type ObsProxy, type ObsProxyOptions, type OwnPage } from './obs-proxy.js';
import { OBS_PREFIX, obsOf } from './obs.js';
import { clientScheme, isRelayOrigin } from './proxy.js';
import { normalizedTarget } from './routes.js';
import { PRODUCT_NAMES } from '../../../shared/shell.js';
import { SWITCHER } from '../../../shared/words.js';

/** These routes exist only in Relay Max. */
const BRAND = PRODUCT_NAMES.max;

let recheckMs = SESSION_RECHECK_MS;
/** Tests: how often an open /obs/ event stream or WebSocket re-checks its Relay session and role. */
export function setObsRecheckMs(ms: number): void {
  recheckMs = ms;
}

let proxyLimits: Pick<ObsProxyOptions, 'handshakeTimeoutMs' | 'maxTunnels' | 'responseTimeoutMs'> = {};
/** Tests: the proxy's timeouts and its limit on open WebSockets, for an app built from now on ({} for the defaults). */
export function setObsProxyLimits(limits: typeof proxyLimits): void {
  proxyLimits = limits;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Whether the raw target smuggles a path a server could read differently: %2f, %5c, %00, a
 * backslash, or an empty segment. With the prefix stripped, /obs//host/x would go upstream as
 * //host/x, which a server that parses its target as a URL takes for the path /x on another host.
 */
export function smugglesPath(rawUrl: string): boolean {
  const pathname = rawUrl.split('?')[0]!;
  // (A target that itself begins with // is no path under /obs/ at all: that is a 404, below.)
  return /%(2f|5c|00)/i.test(pathname) || pathname.includes('\\') || pathname.includes('//', 1);
}

/** The request's target: `path` as CTD OBS Web gets it (the prefix stripped), `public` as the client asked for it; or the refusal. */
export function obsTarget(rawUrl: string): { path: string; public: string } | ObsAnswer {
  if (Buffer.byteLength(rawUrl) > OBS_MAX_URL_BYTES) return { status: 414, code: 'uri_too_long', title: 'Address too long', error: `An address under /obs/ may be at most ${OBS_MAX_URL_BYTES} bytes.` };
  if (smugglesPath(rawUrl)) return { status: 400, code: 'bad_path', title: 'Bad address', error: 'This address is not allowed under /obs/.' };
  const at = normalizedTarget(rawUrl);
  if (!at || !at.path.startsWith(`${OBS_PREFIX}/`)) return { status: 404, code: 'not_found', title: 'Not found', error: 'Not found' };
  return { path: at.path.slice(OBS_PREFIX.length) + at.search, public: at.path + at.search };
}

/** The WebSocket upgrade's socket and the bytes after its headers (@fastify/websocket keeps them on the raw request), or null when this is no upgrade. */
export function upgradeOf(req: FastifyRequest): { socket: Duplex; head: Buffer } | null {
  const upgrade = req.headers.upgrade;
  if (typeof upgrade !== 'string' || upgrade.toLowerCase() !== 'websocket') return null;
  const raw = req.raw as IncomingMessage & Record<symbol, unknown>;
  let socket: Duplex | null = null;
  let head: Buffer = Buffer.alloc(0);
  for (const sym of Object.getOwnPropertySymbols(raw)) {
    if (sym.description === 'ws-socket') socket = raw[sym] as Duplex;
    if (sym.description === 'ws-head' && Buffer.isBuffer(raw[sym])) head = raw[sym] as Buffer;
  }
  // Without @fastify/websocket, an upgrade never reaches a route (Node answers it itself).
  return socket ? { socket, head } : null;
}

function isPageLoad(req: FastifyRequest): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const dest = req.headers['sec-fetch-dest'];
  if (typeof dest === 'string') return dest === 'document';
  return String(req.headers.accept ?? '').includes('text/html');
}

/** Whether the request comes from Relay's own page (or names no other site). `strict`: an Origin is required (WebSockets). */
export function fromRelayPage(req: FastifyRequest, strict: boolean): boolean {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (typeof origin !== 'string') return !strict;
  return isRelayOrigin(origin, clientScheme(req), req.host);
}

const obsRoutes: FastifyPluginAsync<RouteOptions & { webPage?: OwnPage }> = async (app, { services, webPage }) => {
  let proxy: ObsProxy | null = null;
  const limits = proxyLimits;
  const proxyFor = (): ObsProxy | null => {
    const obs = obsOf(services);
    if (!obs) return null;
    proxy ??= createObsProxy({
      target: { host: '127.0.0.1', port: obs.config.webPort },
      // Off (RELAY_PRO_OBS and the Settings toggle) is null: 503 obs_disabled.
      status: () => {
        const s = obs.status();
        return s.enabled ? { state: s.state, restarts: s.restarts } : null;
      },
      identity: obs.identity,
      log: services.log.child({ mod: 'obs-proxy' }),
      recheckMs,
      ownPage: webPage,
      ...limits,
    });
    return proxy;
  };
  // Before Relay's server closes: it waits for every open connection, and a WebSocket or an event
  // stream stays open for as long as its tab does.
  app.addHook('preClose', async () => proxy?.endStreams());
  app.addHook('onClose', async () => proxy?.close());

  app.all(OBS_PREFIX, {
    onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
      reply.hijack();
      const q = (req.raw.url ?? '').indexOf('?');
      const search = q >= 0 ? (normalizedTarget(req.raw.url!)?.search ?? '') : '';
      const ws = upgradeOf(req);
      if (ws) return sendSocket(ws.socket, { status: 404, code: 'not_found', error: 'Not found' });
      reply.raw.writeHead(308, { location: `${OBS_PREFIX}/${search}`, 'cache-control': 'no-store', 'content-length': 0 });
      reply.raw.end();
    },
    handler: async () => undefined,
  });

  app.all(`${OBS_PREFIX}/*`, {
    onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
      reply.hijack();
      const ws = upgradeOf(req);
      const asPage = !ws && isPageLoad(req);
      const refuse = (a: ObsAnswer): void => (ws ? sendSocket(ws.socket, a) : sendHttp(reply.raw, a, asPage, webPage));

      const target = obsTarget(req.raw.url ?? '');
      if ('status' in target) return refuse(target);
      const user = req.user;
      if (!user || !req.authSession) {
        if (asPage) {
          reply.raw.writeHead(302, { location: `/login?next=${encodeURIComponent(target.public)}`, 'cache-control': 'no-store', 'content-length': 0 });
          reply.raw.end();
          req.raw.resume();
          return;
        }
        return refuse({ status: 401, code: 'unauthenticated', title: `Sign in to ${BRAND}`, error: 'Not logged in' });
      }
      const role = obsRoleOf(user);
      if (!role) return refuse({ status: 403, code: 'forbidden', title: `No access to the ${SWITCHER}`, error: `Your ${BRAND} account has no access to the ${SWITCHER}: ask an admin.` });
      if ((ws || !SAFE_METHODS.has(req.method)) && !fromRelayPage(req, Boolean(ws))) {
        return refuse({ status: 403, code: 'origin', title: 'Not allowed', error: `Requests to the ${SWITCHER} must come from ${BRAND}'s own pages.` });
      }
      const p = proxyFor();
      if (!p) return refuse(unavailableAnswer(null));
      // A stream or socket stays open only while its sender is signed in with the same CTD OBS role.
      const session = services.repos ? sessionRevalidator(services, req) : null;
      const stillAllowed = session
        ? () => {
            if (!session()) return false;
            const now = services.repos.users.get(user.id);
            return Boolean(now && obsRoleOf(now) === role);
          }
        : undefined;
      if (ws) return p.upgrade(req, ws.socket, ws.head, target.path, { stillAllowed });
      p.forward(req, reply.raw, target.path, { asPage, stillAllowed });
    },
    handler: async () => undefined,
  });
};

export default obsRoutes;
