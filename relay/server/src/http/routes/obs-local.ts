// CTD OBS on the server [admin] (docs/SRT.md → CTD OBS on the server, docs/API.md §21):
//
//   GET /api/obs-local/:profileId   which inputs CTD OBS (server) feeds, and whether it is publishing
//   PUT /api/obs-local/:profileId   { landscape?, vertical? }: mark / unmark them (audited)
//
// No secrets here: the local OBS gets its URLs from GET /api/v1/obs/local/media (loopback only).

import type { FastifyPluginAsync } from 'fastify';
import { DEFAULT_PROFILE_ID } from '../../../../shared/types.js';
import { ObsLocalInputsBody } from '../../api/obs-local-media.js';
import { obsLocalOf } from '../../media/obs-local.js';
import { audit, requireAdmin, sendError, type RouteOptions } from '../guards.js';

const obsLocalRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  const known = (id: string) => id === DEFAULT_PROFILE_ID || !!services.repos.profiles.get(id);

  app.get<{ Params: { profileId: string } }>('/api/obs-local/:profileId', { preHandler: requireAdmin }, async (req, reply) => {
    const obsLocal = obsLocalOf(services);
    if (!obsLocal) return sendError(reply, 503, 'CTD OBS (server) is not available on this server.', 'unavailable');
    if (!known(req.params.profileId)) return sendError(reply, 404, 'Profile not found', 'unknown_profile');
    return reply.header('cache-control', 'no-store').send(obsLocal.inputs(req.params.profileId));
  });

  app.put<{ Params: { profileId: string } }>('/api/obs-local/:profileId', { preHandler: requireAdmin }, async (req, reply) => {
    const obsLocal = obsLocalOf(services);
    if (!obsLocal) return sendError(reply, 503, 'CTD OBS (server) is not available on this server.', 'unavailable');
    const id = req.params.profileId;
    if (!known(id)) return sendError(reply, 404, 'Profile not found', 'unknown_profile');
    const body = ObsLocalInputsBody.safeParse(req.body ?? {});
    if (!body.success) return sendError(reply, 400, 'Body: {"landscape": true|false, "vertical": true|false} (either or both).', 'invalid');
    const changed = await obsLocal.setMarked(id, body.data);
    if (changed.length > 0) audit(services, req, 'obs_local.inputs', `profile=${id} fed by CTD OBS (server): ${obsLocal.marked(id).join(', ') || 'none'}`);
    return reply.header('cache-control', 'no-store').send(obsLocal.inputs(id));
  });
};

export default obsLocalRoutes;
