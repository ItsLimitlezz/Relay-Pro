// Relay Max, Settings › Video › NDI: the video engine's NDI (sending the show as NDI® on the local
// network), read and changed by an admin through Relay.
//
//   GET /api/system/ndi   [admin]  the engine's NDI as it has it (shared/ndi-settings.ts)
//   PUT /api/system/ndi   [admin]  any part of it (mode, program, vertical, paused, setup)
//
// The engine holds it (its own GET/PUT /api/ndi, loopback only, signed with the identity of
// whoever asked: studio/obs-call.ts); Relay keeps nothing. 404 on a Relay without the engine.
// An engine from before it had /api/ndi answers 404 there, and Relay says that, not a read that
// failed. The engine's own words for a refusal (400, 409, 503) come back as they are.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { NDI_MODES, readNdiState, type NdiChange, type NdiState } from '../../../../shared/ndi-settings.js';
import type { AppServices } from '../../services.js';
import { obsOf } from '../../studio/obs.js';
import { obsCall, obsCallError, type ObsCallResult } from '../../studio/obs-call.js';
import { audit, requireAdmin, sendError } from '../guards.js';

/** What the routes answer on a server that has no engine (Relay Pro). */
const NO_ENGINE = 'This server has no video engine';
/** An engine from before it could be asked for its NDI (its own call answers 404). */
const NDI_TOO_OLD = 'This video engine is too old for NDI.';
const UNREADABLE = 'The video engine answered with something Relay can\'t read.';

// The shape only: the engine checks every value against what it can do, and its words come back.
const changeBody = z
  .object({
    mode: z.enum(NDI_MODES).optional(),
    program: z.boolean().optional(),
    vertical: z.boolean().optional(),
    paused: z.boolean().optional(),
    setup: z.literal(true).optional(),
  })
  .strict();

const json = (text: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** Why the engine gave no usable answer, in words. */
function problemOf(answer: ObsCallResult): string {
  if (answer.status === 404) return NDI_TOO_OLD;
  return obsCallError(answer) ?? UNREADABLE;
}

export function registerNdiRoutes(app: FastifyInstance, services: AppServices): void {
  app.get('/api/system/ndi', { preHandler: requireAdmin }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    const answer = await obsCall(obs, req, 'GET', '/api/ndi');
    const state = answer.status === 200 ? readNdiState(json(answer.body)) : null;
    void reply.header('cache-control', 'no-store');
    if (!state) return sendError(reply, 503, problemOf(answer), answer.status === 404 ? 'obs_no_ndi' : 'obs_unavailable');
    return reply.send(state);
  });

  app.put('/api/system/ndi', { preHandler: requireAdmin }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    const parsed = changeBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'That is not an NDI setting Relay knows', 'invalid');
    const change: NdiChange = parsed.data;
    if (Object.keys(change).length === 0) return sendError(reply, 400, 'Nothing to change', 'invalid');
    const answer = await obsCall(obs, req, 'PUT', '/api/ndi', { body: JSON.stringify(change) });
    const state = answer.status === 200 ? readNdiState(json(answer.body)) : null;
    void reply.header('cache-control', 'no-store');
    if (state) {
      // A mode and switches: nothing here is a secret or an address.
      audit(services, req, 'obs.ndi', JSON.stringify(change).slice(0, 200));
      return reply.send(state);
    }
    const error = problemOf(answer);
    // The engine's words, as they are: a value it won't take (400), or an NDI that said no (409).
    if (answer.status === 400) return sendError(reply, 400, error, 'invalid');
    if (answer.status === 404) return sendError(reply, 404, error, 'obs_no_ndi');
    if (answer.status === 409) return sendError(reply, 409, error, 'obs_ndi_refused');
    if (answer.status === 403) return sendError(reply, 403, error, 'forbidden');
    return sendError(reply, 503, error, 'obs_unavailable');
  });
}
