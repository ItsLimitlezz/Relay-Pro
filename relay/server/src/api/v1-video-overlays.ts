// Relay Max: where the engine's own Overlay sources draw from (docs/relay-pro/OBS.md → The engine's
// own Overlay source).
//
//   GET /video/overlays   the built-in token of the video engine, on the internal link, and nobody
//                         else: { overlays: [{ id, name, problem, canvases: [{ id, width, height, url }] }] }
//
// THE ANSWER HOLDS EVERY OVERLAY'S KEY. So: that one token (by its id: a token somebody made with
// the same name or scopes is not it), that one listener, and the scope `overlays:render`, which no
// page, no pairing and no scope upgrade can give (shared/types.ts, BUILTIN_ONLY_SCOPES). Anyone else
// with a good token is answered 403 `internal_only`, and without one 401, as everywhere: a signed-in
// browser is nobody here. Never cached, never logged, and no page of another origin may read it.
//
// Relay Pro has no such route. It is not in the API's document (openapi.ts): nobody else can call it.
// The contract is in docs/relay-pro/OBS.md.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { VideoOverlaysRenderResponse } from '../../../shared/video-overlays.js';
import { isMax } from '../edition.js';
import { obsOf } from '../studio/obs.js';
import { overlayRenderOf } from '../studio/overlay-render.js';
import { StudioUnavailable } from '../studio/video-overlays.js';
import { PROBLEM_CONTENT_TYPE, problem, sendProblem } from './http.js';
import { isObsBuiltinRequest } from './obs-builtin.js';
import type { V1Context } from './v1.js';

const SCOPE = 'overlays:render';

export function registerVideoOverlayRenderRoutes(app: FastifyInstance, ctx: V1Context): void {
  const { services, requireToken, authOf } = ctx;
  if (!isMax(services.config)) return; // no such route in Relay Pro
  const checkToken = requireToken(null);

  const engineOnly = async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    reply.header('cache-control', 'no-store');
    reply.removeHeader('access-control-allow-origin');
    if (!obsOf(services)) return sendProblem(reply, 404, 'not_found', `No such endpoint: ${req.method} ${req.url.split('?')[0] ?? ''}`);
    await checkToken(req, reply);
    if (reply.sent) return reply;
    const { token } = authOf(req);
    if (!isObsBuiltinRequest(services, req, token)) return sendProblem(reply, 403, 'internal_only', "This is for the video engine on this server only: its own token, on Relay's internal link.");
    if (!token.scopes.includes(SCOPE)) return sendProblem(reply, 403, 'missing_scope', `This token needs the ${SCOPE} scope.`);
    return undefined;
  };

  app.get('/video/overlays', { preHandler: engineOnly, exposeHeadRoute: false }, async (_req, reply) => {
    const render = overlayRenderOf(services);
    try {
      if (!render) throw new StudioUnavailable('Overlays are switched off on this server.');
      const body: VideoOverlaysRenderResponse = { overlays: await render.read() };
      return await reply.send(body);
    } catch (err) {
      // `error` beside this API's own fields: it is what the engine shows a person.
      const error = err instanceof StudioUnavailable ? err.message : "Overlays can't be read right now. Try again in a moment.";
      reply.header('retry-after', '2');
      return reply.code(503).type(PROBLEM_CONTENT_TYPE).send({ ...problem(503, 'overlays_unavailable', error), error });
    }
  });
}
