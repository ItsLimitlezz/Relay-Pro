// CTD OBS on the server [admin] (docs/SRT.md → CTD OBS on the server, docs/API.md §21):
//
//   GET /api/obs-local/:profileId   which inputs CTD OBS (server) feeds, and whether it is publishing
//   PUT /api/obs-local/:profileId   { landscape?, vertical? }: mark / unmark them (audited)
//
// No secrets here: the local OBS gets its URLs from GET /api/v1/obs/local/media (loopback only).
// While CTD OBS on this server is switched off both answer 409 `obs_disabled`, as R1's admin
// routes do (POST /api/system/obs/start): a mark means nothing then. Marking while the profile is
// live is 409 `session_live`.

import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { DEFAULT_PROFILE_ID } from '../../../../shared/types.js';
import { ObsLocalInputsBody } from '../../api/obs-local-media.js';
import { ObsLocalLiveError, obsLocalOf, type ObsLocal } from '../../media/obs-local.js';
import { audit, requireAdmin, sendError, type RouteOptions } from '../guards.js';
import { SWITCHER, VIDEO_CAP } from '../../../../shared/words.js';

const obsLocalRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  const known = (id: string) => id === DEFAULT_PROFILE_ID || !!services.repos.profiles.get(id);

  /** The service while server mode is on; else null, after the answer was sent. */
  const onOr409 = (reply: FastifyReply): ObsLocal | null => {
    const obsLocal = obsLocalOf(services);
    if (!obsLocal) {
      void sendError(reply, 503, 'This server has no video engine.', 'unavailable');
      return null;
    }
    if (!obsLocal.on) {
      void sendError(reply, 409, `${VIDEO_CAP} is switched off; switch it on first`, 'obs_disabled');
      return null;
    }
    return obsLocal;
  };

  app.get<{ Params: { profileId: string } }>('/api/obs-local/:profileId', { preHandler: requireAdmin }, async (req, reply) => {
    const obsLocal = onOr409(reply);
    if (!obsLocal) return reply;
    if (!known(req.params.profileId)) return sendError(reply, 404, 'Profile not found', 'unknown_profile');
    return reply.header('cache-control', 'no-store').send(obsLocal.inputs(req.params.profileId));
  });

  app.put<{ Params: { profileId: string } }>('/api/obs-local/:profileId', { preHandler: requireAdmin }, async (req, reply) => {
    const obsLocal = onOr409(reply);
    if (!obsLocal) return reply;
    const id = req.params.profileId;
    if (!known(id)) return sendError(reply, 404, 'Profile not found', 'unknown_profile');
    const body = ObsLocalInputsBody.safeParse(req.body ?? {});
    if (!body.success) return sendError(reply, 400, 'Body: {"landscape": true|false, "vertical": true|false} (either or both).', 'invalid');
    let changed;
    try {
      changed = await obsLocal.setMarked(id, body.data);
    } catch (err) {
      if (err instanceof ObsLocalLiveError) return sendError(reply, 409, err.message, err.code);
      throw err;
    }
    if (changed.length > 0) audit(services, req, 'obs_local.inputs', `profile=${id} fed by the ${SWITCHER}: ${obsLocal.marked(id).join(', ') || 'none'}`);
    return reply.header('cache-control', 'no-store').send(obsLocal.inputs(id));
  });
};

export default obsLocalRoutes;
