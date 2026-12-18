// Relay Pro's shell (docs/PLAN.md §9, one interface): the product name, the menu for this person,
// how to sign out and the build, for the Studio (CTD Overlay's admin UI under /studio/) to draw
// the same header and footer as Relay's web UI; and the live side of that header (profiles and
// their status, pairing requests), which Relay's web UI has from its live socket. All of it is
// defined once, in shared/shell.ts. Read-only, and nothing in it is secret.

import type { FastifyPluginAsync } from 'fastify';
import { shellResponse, shellStatus, SHELL_STATUS_PATH } from '../../../../shared/shell.js';
import { API_REVISION } from '../../api/openapi.js';
import { studioOf } from '../../studio/index.js';
import { editionOf } from '../../edition.js';
import { obsOf } from '../../studio/obs.js'; // Relay Max
import { requireUser, sendError, type RouteOptions } from '../guards.js';

const shellRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  app.get('/api/pro/shell', { preHandler: requireUser }, async (req, reply) => {
    if (!req.user) return sendError(reply, 401, 'Not logged in', 'unauthenticated');
    // Studio items only while the Studio is on (STUDIO not off, Overlay found: studio/config.ts).
    const studioEnabled = studioOf(services)?.config.enabled === true;
    const { version, build } = services.config;
    const running = { version, commit: build?.commit ?? null, buildDate: build?.date ?? null, apiRevision: API_REVISION };
    // Relay Max: the CTD OBS item (/obs/) while CTD OBS on this server is on.
    const obsEnabled = obsOf(services)?.status().enabled === true;
    return reply.header('cache-control', 'no-store').send(shellResponse(req.user, studioEnabled, running, obsEnabled, editionOf(services.config)));
  });

  app.get(SHELL_STATUS_PATH, { preHandler: requireUser }, async (req, reply) => {
    if (!req.user) return sendError(reply, 401, 'Not logged in', 'unauthenticated');
    // Pairing requests are an admin's to see (as GET /api/pairings): shellStatus leaves them out for others.
    const pairings = req.user.role === 'admin' ? services.pairings.list() : [];
    return reply.header('cache-control', 'no-store').send(shellStatus(req.user.role, services.orchestrators.summaries(), pairings, Date.now()));
  });
};

export default shellRoutes;
