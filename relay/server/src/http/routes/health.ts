import type { FastifyPluginAsync } from 'fastify';
import { studioOf } from '../../studio/index.js';
import { obsOf } from '../../studio/obs.js';
import type { RouteOptions } from '../guards.js';

function obsState(services: object): { obs?: string } {
  try {
    const status = obsOf(services)?.status();
    return status?.enabled ? { obs: status.state } : {};
  } catch {
    return {};
  }
}

const healthRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  // ok is Relay's own health: the Studio (CTD Overlay) is a child it restarts, never a reason to
  // restart the container, so its state is only reported. The same for CTD OBS (studio/obs.ts).
  // `obs` is there only while CTD OBS is switched on (RELAY_PRO_OBS=1 or the Settings toggle): with
  // it off this answer is what it was before Relay Pro Max. Reading it never fails the answer.
  app.get('/healthz', async () => {
    const studio = studioOf(services);
    return { ok: true, version: services.config.version, ...(studio ? { studio: studio.status().state } : {}), ...obsState(services) };
  });
};

export default healthRoutes;
