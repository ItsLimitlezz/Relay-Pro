// Relay Max: the Studio's overlays, put into the Switcher by Relay (docs/relay-pro/OBS.md →
// Overlays in the Switcher). For the overlay's page in the Studio ("Add to the Switcher") and for
// the Switcher's own page.
//
//   GET  /api/system/video/overlays           [admin, operator]  { overlays: [{ id, name, width, height, updatedAt }] }
//   POST /api/system/video/overlays/:id/add   [admin, operator]  { scene? } → { result: 'added' | 'already', scene, source }
//
// A signed-in web session, the POST with its CSRF token (http/auth-plugin.ts), never cached. The
// browser names an overlay by its id and, if it likes, a scene by its name: nothing else. Relay's
// server reads the overlay's address and size from the Studio itself and gives them to the engine
// over loopback (studio/video-overlays.ts). The address holds the overlay's key: no answer here
// has it, no error repeats it, and nothing is logged of it.
//
// 404 on a Relay without the engine (Relay Pro).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { VIDEO_OVERLAYS_PATH, type VideoOverlayAddResponse, type VideoOverlaysResponse } from '../../../../shared/video-overlays.js';
import { SWITCHER, VIDEO_CAP } from '../../../../shared/words.js';
import type { AppServices } from '../../services.js';
import { obsRoleOf } from '../../studio/identity.js';
import { studioOf } from '../../studio/index.js';
import { obsOf } from '../../studio/obs.js';
import { ObsWsRefused, ObsWsUnavailable } from '../../studio/obs-ws.js';
import {
  addOverlayToScene,
  listStudioOverlays,
  OVERLAY_ID_RE,
  OverlayHasNoPage,
  readStudioOverlay,
  SceneNotFound,
  studioCallerFor,
  StudioUnavailable,
  watchVideoOverlays,
} from '../../studio/video-overlays.js';
import { audit, requireUser, sendError } from '../guards.js';

const NO_ENGINE = 'This server has no video engine';
const NO_OVERLAY = 'There is no such overlay. It may have been deleted.';

const noControls = (s: string): boolean => !/[\u0000-\u001f\u007f]/.test(s);
// `sceneUuid` may join `scene` later, to name a scene of the vertical canvas; it is not taken today.
const addBody = z.strictObject({ scene: z.string().min(1).max(256).refine(noControls).optional() });

/** Those the Switcher is for (the roles its page is for: admins and operators). False: answered 403. */
async function mayUseSwitcher(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (req.user && obsRoleOf(req.user) !== null) return true;
  await sendError(reply, 403, `Only administrators and operators can use the ${SWITCHER}.`, 'forbidden');
  return false;
}

export function registerVideoOverlayRoutes(app: FastifyInstance, services: AppServices): void {
  // Relay's own overlay sources follow their overlays' addresses (a new key, another port): looked
  // at when the engine becomes ready and when the Studio's overlays change. Nothing without the engine.
  if (obsOf(services)) {
    const repair = watchVideoOverlays(services);
    app.addHook('onClose', async () => repair.stop());
  }

  app.get(VIDEO_OVERLAYS_PATH, { preHandler: requireUser }, async (req, reply) => {
    if (!obsOf(services)) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    if (!(await mayUseSwitcher(req, reply))) return reply;
    void reply.header('cache-control', 'no-store');
    const studio = studioOf(services);
    if (!studio?.config.enabled) return sendError(reply, 503, 'Overlays are switched off on this server.', 'studio_unavailable');
    try {
      const body: VideoOverlaysResponse = { overlays: await listStudioOverlays(studio, studioCallerFor(studio, req)) };
      return await reply.send(body);
    } catch (err) {
      return sendError(reply, 503, err instanceof StudioUnavailable ? err.message : "Overlays can't be read right now.", 'studio_unavailable');
    }
  });

  app.post(`${VIDEO_OVERLAYS_PATH}/:id/add`, { preHandler: requireUser }, async (req, reply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: NO_ENGINE, code: 'not_found' });
    if (!(await mayUseSwitcher(req, reply))) return reply;
    void reply.header('cache-control', 'no-store');
    const id = (req.params as { id?: unknown }).id;
    if (typeof id !== 'string' || !OVERLAY_ID_RE.test(id)) return sendError(reply, 404, NO_OVERLAY, 'overlay_not_found');
    const parsed = addBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'The body is { "scene": "a scene\'s name" }, or nothing for the scene that is on air.', 'invalid');
    const studio = studioOf(services);
    if (!studio?.config.enabled) return sendError(reply, 503, 'Overlays are switched off on this server.', 'studio_unavailable');
    try {
      const overlay = await readStudioOverlay(studio, studioCallerFor(studio, req), id);
      if (!overlay) return await sendError(reply, 404, NO_OVERLAY, 'overlay_not_found');
      const done: VideoOverlayAddResponse = await addOverlayToScene(obs, studio.config.port, overlay, parsed.data.scene);
      // Names only: the overlay's, the scene's, the source's.
      if (done.result === 'added') audit(services, req, 'obs.overlay', `"${overlay.name}" added to scene "${done.scene}" as "${done.source}"`.slice(0, 400));
      return await reply.send(done);
    } catch (err) {
      // Every sentence here is Relay's own: none repeats an address or what the engine said.
      if (err instanceof SceneNotFound) return sendError(reply, 404, `The ${SWITCHER} has no scene with that name. It may have been renamed or removed.`, 'scene_not_found');
      if (err instanceof StudioUnavailable) return sendError(reply, 503, err.message, 'studio_unavailable');
      if (err instanceof OverlayHasNoPage) return sendError(reply, 409, err.message, 'overlay_no_page');
      if (err instanceof ObsWsUnavailable) return sendError(reply, 503, err.message, 'obs_unavailable');
      if (err instanceof ObsWsRefused) return sendError(reply, 502, `${VIDEO_CAP} could not add the overlay. Nothing was changed in the scene.`, 'obs_refused');
      return sendError(reply, 502, `${VIDEO_CAP} could not add the overlay.`, 'obs_refused');
    }
  });
}
