// Relay Pro's shell (docs/PLAN.md §9, one interface): the product name, the menu for this person
// and how to sign out, for the Studio (CTD Overlay's admin UI under /studio/) to draw the same
// header as Relay's web UI. The menu itself is defined once, in shared/shell.ts. Read-only, and
// nothing in it is secret.

import type { FastifyPluginAsync } from 'fastify';
import { shellResponse } from '../../../../shared/shell.js';
import { studioOf } from '../../studio/index.js';
import { requireUser, sendError, type RouteOptions } from '../guards.js';

const shellRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  app.get('/api/pro/shell', { preHandler: requireUser }, async (req, reply) => {
    if (!req.user) return sendError(reply, 401, 'Not logged in', 'unauthenticated');
    // Studio items only while the Studio is on (STUDIO not off, Overlay found: studio/config.ts).
    const studioEnabled = studioOf(services)?.config.enabled === true;
    return reply.header('cache-control', 'no-store').send(shellResponse(req.user, studioEnabled));
  });
};

export default shellRoutes;
