// The Studio's API as part of this one: /api/v1/studio/… is Overlay's /api/v1/… (overlays,
// templates, shows, state, events), with a Relay token (`ctd_pat_…`) like every other endpoint here.
// Relay Pro is one product, so one address, one token and one document (openapi-studio.ts) open all
// of it. Overlay's own address and tokens (/studio/api/v1, `skp_pat_…`) keep working as they were.
//
// The token needs a studio: scope (shared/types.ts). Relay checks the token, its rate limit and
// whether it may change anything; then Overlay gets the request with a signed header that names the
// token and its level (studio/identity.ts), never the token itself, and checks each route's own
// permission. Overlay's accounts, sign-in, set-up and tokens are never reached this way: people and
// tokens are Relay's here.
//
// Forwarded from onRequest, before the body is read, so uploads and event streams pass as they are.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiScope, ApiTokenInfo } from '../../../shared/types.js';
import { studioOf } from '../studio/index.js';
import type { StudioTokenLevel } from '../studio/identity.js';
import { STUDIO_PREFIX } from '../studio/config.js';
import { createStudioProxy } from '../studio/proxy.js';
import { normalizedTarget } from '../studio/routes.js';
import { brandOf } from '../edition.js';
import { sendProblem, type ConcurrencyLimiter } from './http.js';
import { STUDIO_API_PREFIX, STUDIO_HIDDEN } from './openapi-studio.js';
import type { V1Context } from './v1.js';
import { wordsAreMax } from '../../../shared/words.js';

/** How often an open event stream re-checks that its token still holds. */
const TOKEN_RECHECK_MS = 30_000;

/** The signed header carries the address, and the Studio takes a header of at most 4096 characters. */
const MAX_PATH = 2048;

/** The highest studio: scope, as Overlay is told it; null without one. */
export function studioLevelOf(scopes: readonly ApiScope[]): StudioTokenLevel | null {
  if (scopes.includes('studio:admin')) return 'admin';
  if (scopes.includes('studio:write')) return 'write';
  return scopes.includes('studio:read') ? 'read' : null;
}

/** Overlay's path for this request's (`/api/v1/studio/overlays?x` → `/api/v1/overlays?x`), or null when it isn't one a token may ask for. */
export function studioUpstreamPath(rawUrl: string, apiPrefix: string): string | null {
  const at = normalizedTarget(rawUrl);
  const base = `${apiPrefix}${STUDIO_API_PREFIX}/`;
  if (!at || !at.path.startsWith(base)) return null;
  const rest = at.path.slice(base.length);
  let first: string;
  try {
    // Every segment must decode, as Overlay's router needs it to.
    first = rest.split('/').map((s) => decodeURIComponent(s))[0] ?? '';
  } catch {
    return null;
  }
  if (!first || STUDIO_HIDDEN.has(first)) return null;
  // The token belongs in the header; one sent in the address as well stays with Relay.
  const query = new URLSearchParams(at.search);
  if (!query.has('access_token')) return `/api/v1/${rest}${at.search}`;
  query.delete('access_token');
  return `/api/v1/${rest}${query.size ? `?${query.toString()}` : ''}`;
}

export function registerStudioApiRoutes(app: FastifyInstance, ctx: V1Context, cors: Record<string, string>, streams: ConcurrencyLimiter): void {
  const { services, requireToken, authOf } = ctx;
  const studio = studioOf(services);
  const off = wordsAreMax() ? 'Overlays are turned off on this server (STUDIO=off).' : 'The Studio is turned off on this server (STUDIO=off).';
  const proxy = studio
    ? createStudioProxy({
        target: { host: '127.0.0.1', port: studio.config.port },
        status: () => (studio.config.enabled ? studio.status() : null),
        log: services.log.child({ mod: 'studio-api' }),
        identity: studio.identity,
        recheckMs: TOKEN_RECHECK_MS,
        brand: brandOf(services.config),
      })
    : null;
  if (proxy) app.addHook('onClose', async () => proxy.close());

  const checkToken = requireToken(null);
  const answerHeaders = { ...cors, 'access-control-expose-headers': 'ETag, Location, Retry-After, WWW-Authenticate' };

  /** The token's level for this request, or undefined once a problem has been sent. */
  function levelFor(token: ApiTokenInfo, req: FastifyRequest, reply: FastifyReply): StudioTokenLevel | undefined {
    const reads = req.method === 'GET' || req.method === 'HEAD';
    const level = studioLevelOf(token.scopes);
    if (!level || (level === 'read' && !reads)) {
      void sendProblem(reply, 403, 'missing_scope', `This token needs the ${reads ? 'studio:read' : 'studio:write'} scope. Create a token with it in Settings → API.`);
      return undefined;
    }
    // Such a token can't be made (ADMIN_ONLY_SCOPES); one that is there all the same goes no further.
    if ((token.profileId ?? null) !== null) {
      void sendProblem(reply, 403, 'profile_forbidden', `${wordsAreMax() ? 'Overlays aren\'t' : "The Studio isn't"} divided by profile: a token limited to one profile can't use ${wordsAreMax() ? 'them' : 'it'}.`);
      return undefined;
    }
    return level;
  }

  app.route({
    method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    url: `${STUDIO_API_PREFIX}/*`,
    onRequest: async (req, reply) => {
      await checkToken(req, reply);
      if (reply.sent) return reply;
      const { token, secret } = authOf(req);
      const level = levelFor(token, req, reply);
      if (!level) return reply;
      const path = studioUpstreamPath(req.raw.url ?? '', app.prefix);
      if (!path) return sendProblem(reply, 404, 'not_found', `No such endpoint: ${req.method} ${req.url.split('?')[0] ?? ''}`);
      if (path.length > MAX_PATH) return sendProblem(reply, 414, 'invalid', `The address is too long (at most ${MAX_PATH} characters).`);
      if (!proxy || !studio?.config.enabled) return sendProblem(reply, 503, 'unavailable', off);
      // An event stream takes one of the token's few places, the same ones Relay's own takes. A HEAD
      // too: the Studio leaves it open unanswered.
      if (path.split('?')[0]!.split('/').map(decodeURIComponent).filter(Boolean).join('/') === 'api/v1/events' && req.method !== 'POST') {
        if (!streams.acquire(token.id)) {
          reply.header('retry-after', '30');
          return sendProblem(reply, 429, 'rate_limited', `At most ${streams.max} event streams per token are open at once.`);
        }
        reply.raw.once('close', () => streams.release(token.id));
      }
      proxy.forward(req, reply, path, STUDIO_PREFIX, {
        token: { id: token.id, name: token.name, level },
        answerHeaders,
        // An open event stream ends when the token is revoked or loses the scope.
        stillAllowed: () => studioLevelOf(services.repos.apiTokens.verify(secret)?.scopes ?? []) !== null,
      });
      return reply;
    },
    handler: async () => undefined,
  });
}
