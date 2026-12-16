import type { FastifyPluginAsync } from 'fastify';
import { studioOf } from '../../studio/index.js';
import { obsOf } from '../../studio/obs.js';
import type { RouteOptions } from '../guards.js';

const healthRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  // ok is Relay's own health: the Studio (CTD Overlay) is a child it restarts, never a reason to
  // restart the container, so its state is only reported. The same for CTD OBS (studio/obs.ts).
  app.get('/healthz', async () => {
    const studio = studioOf(services);
    const obs = obsOf(services);
    return { ok: true, version: services.config.version, ...(studio ? { studio: studio.status().state } : {}), ...(obs ? { obs: obs.status().state } : {}) };
  });
};

export default healthRoutes;
