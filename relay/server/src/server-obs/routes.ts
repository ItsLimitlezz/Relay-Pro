// CTD OBS on this server (Relay Pro Max), Settings → OBS → "CTD OBS on this server":
//
//   GET  /api/obs/server    [user]  the switch, whether RELAY_PRO_OBS forces it, the status block
//   PUT  /api/obs/server    [admin] { enabled }: the Settings switch (audited)
//   POST /api/obs/restart   [admin] restart CTD OBS (audited); 409 while server mode is off,
//                                   503 when this server has no CTD OBS supervisor
//
// Read by the dashboard card and the "OBS" nav item too, so any signed-in user may GET it.

import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { ServerObsResponse } from '../../../shared/server-obs.js';
import { audit, requireAdmin, requireUser, sendError, type RouteOptions } from '../http/guards.js';
import { installErrorHandler } from '../http/validation.js';
import type { AppServices } from '../services.js';
import { serverObsEnabled, serverObsEnvForced, serverObsOf, serverObsSetting, serverObsStatus, setServerObsSetting } from './server-obs.js';

const UpdateBody = z.strictObject({ enabled: z.boolean() });

export function serverObsResponse(services: AppServices, env: NodeJS.ProcessEnv = process.env): ServerObsResponse {
  const settings = services.repos.settings;
  const enabled = serverObsEnabled(settings, env);
  return {
    setting: serverObsSetting(settings),
    envForced: serverObsEnvForced(env),
    available: serverObsOf(services) !== null,
    status: serverObsStatus(services, enabled),
  };
}

export interface ServerObsRouteOptions extends RouteOptions {
  /** Tests: the environment to read RELAY_PRO_OBS from. */
  env?: NodeJS.ProcessEnv;
}

const serverObsRoutes: FastifyPluginAsync<ServerObsRouteOptions> = async (app, { services, env = process.env }) => {
  installErrorHandler(app);
  const send = (reply: import('fastify').FastifyReply) => reply.header('cache-control', 'no-store').send(serverObsResponse(services, env));

  app.get('/api/obs/server', { preHandler: requireUser }, async (_req, reply) => send(reply));

  app.put('/api/obs/server', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = UpdateBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'enabled: true or false', 'invalid');
    const settings = services.repos.settings;
    const before = serverObsEnabled(settings, env);
    if (serverObsSetting(settings) !== parsed.data.enabled) {
      setServerObsSetting(settings, parsed.data.enabled);
      audit(services, req, parsed.data.enabled ? 'server_obs.on' : 'server_obs.off', 'CTD OBS on this server (Settings → OBS)');
    }
    const after = serverObsEnabled(settings, env);
    const controller = serverObsOf(services);
    if (controller && before !== after) await controller.setEnabled(after);
    return send(reply);
  });

  app.post('/api/obs/restart', { preHandler: requireAdmin }, async (req, reply) => {
    const controller = serverObsOf(services);
    if (!controller) return sendError(reply, 503, 'CTD OBS is not available on this server.', 'unavailable');
    if (!serverObsEnabled(services.repos.settings, env)) return sendError(reply, 409, 'CTD OBS on this server is off. Turn it on first.', 'off');
    await controller.restart();
    audit(services, req, 'server_obs.restart', 'CTD OBS on this server restarted');
    return send(reply);
  });
};

export default serverObsRoutes;
