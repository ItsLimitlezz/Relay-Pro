// Relay Max: the first-start guide (shared/first-start.ts; docs/relay-pro/ONE-SCREEN.md).
//
// Whether it was finished or skipped is this server's to know, not a browser's: one small setting.
// The guide adds the camera and the destination with the routes those have; `finish` does what is
// left: the camera into the first scene (studio/first-scene.ts) and, if a template was chosen, one
// overlay from it into the same scene. It can be asked again after it failed half way: a camera
// that is in the scene stays, and the overlay made before is used, not made twice.
//
// Admins only, like the rest of setting the server up. 404 in Relay Pro.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { FIRST_START_PATH, type FirstStartFinishResponse, type FirstStartResponse, type FirstStartState, type FirstStartTemplatesResponse } from '../../../../shared/first-start.js';
import { GUEST_SLOT_RE } from '../../../../shared/guest-feeds.js';
import { VIDEO_CAP } from '../../../../shared/words.js';
import { guestFeedsOf } from '../../api/guest-feeds.js';
import { isMax } from '../../edition.js';
import type { AppServices } from '../../services.js';
import { listFirstTemplates, makeFirstOverlay, TEMPLATE_ID_RE, TemplateNotFound } from '../../studio/first-overlay.js';
import { putCameraInFirstScene, type FirstScene } from '../../studio/first-scene.js';
import { studioOf } from '../../studio/index.js';
import { obsOf } from '../../studio/obs.js';
import { ObsWsRefused, ObsWsUnavailable } from '../../studio/obs-ws.js';
import { addOverlayToScene, OverlayHasNoPage, readStudioOverlay, SceneNotFound, studioCallerFor, StudioUnavailable, type StudioOverlay } from '../../studio/video-overlays.js';
import { audit, requireAdmin, sendError } from '../guards.js';

/** Settings key: `{ state, overlay? }`. No row: nobody has seen the guide through. */
export const FIRST_START_SETTING = 'relayMax.firstStart';

interface Saved {
  state?: unknown;
  /** The overlay an attempt made that did not get to its end, and the template it is from. */
  overlay?: { id: string; template: string };
}

const stateBody = z.strictObject({ state: z.enum(['done', 'skipped']) });
const finishBody = z.strictObject({
  profileId: z.string().min(1).max(128),
  camera: z.string().regex(GUEST_SLOT_RE).nullable(),
  template: z.string().regex(TEMPLATE_ID_RE).nullable(),
});

export function registerFirstStartRoutes(app: FastifyInstance, services: AppServices): void {
  const saved = (): Saved => {
    const value = services.repos.settings.get<unknown>(FIRST_START_SETTING, null);
    return value !== null && typeof value === 'object' ? (value as Saved) : {};
  };
  const stateNow = (): FirstStartState => {
    const { state } = saved();
    return state === 'done' || state === 'skipped' ? state : 'new';
  };
  const answer = (): FirstStartResponse => ({ state: stateNow(), show: stateNow() === 'new' });
  /** False: this is Relay Pro, answered 404. */
  const here = async (reply: FastifyReply): Promise<boolean> => {
    void reply.header('cache-control', 'no-store');
    if (isMax(services.config)) return true;
    await sendError(reply, 404, 'Not found', 'not_found');
    return false;
  };
  let finishing = false;

  app.get(FIRST_START_PATH, { preHandler: requireAdmin }, async (_req, reply) => {
    if (!(await here(reply))) return reply;
    return reply.send(answer());
  });

  app.put(FIRST_START_PATH, { preHandler: requireAdmin }, async (req, reply) => {
    if (!(await here(reply))) return reply;
    const parsed = stateBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Body must be { "state": "done" | "skipped" }', 'invalid');
    // Opened again from Settings and skipped: it was finished once, and stays so.
    if (stateNow() !== 'done' && stateNow() !== parsed.data.state) {
      services.repos.settings.set(FIRST_START_SETTING, { ...saved(), state: parsed.data.state });
      audit(services, req, 'first-start', parsed.data.state);
    }
    return reply.send(answer());
  });

  app.get(`${FIRST_START_PATH}/templates`, { preHandler: requireAdmin }, async (req, reply) => {
    if (!(await here(reply))) return reply;
    const studio = studioOf(services);
    if (!studio?.config.enabled) return sendError(reply, 503, 'Overlays are switched off on this server.', 'studio_unavailable');
    try {
      return await reply.send({ templates: await listFirstTemplates(studio, req) } satisfies FirstStartTemplatesResponse);
    } catch (err) {
      return sendError(reply, 503, err instanceof StudioUnavailable ? err.message : "The templates can't be read right now.", 'studio_unavailable');
    }
  });

  app.post(`${FIRST_START_PATH}/finish`, { preHandler: requireAdmin }, async (req, reply) => {
    if (!(await here(reply))) return reply;
    const parsed = finishBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'The body is { "profileId", "camera": a feed or null, "template": a template or null }.', 'invalid');
    const { profileId, camera, template } = parsed.data;
    if (!services.repos.profiles.get(profileId)) return sendError(reply, 404, 'Profile not found', 'unknown_profile');
    const feed = camera ? guestFeedsOf(services)?.list(profileId).guestFeeds.find((g) => g.slot === camera) : null;
    if (camera && !feed) return sendError(reply, 404, 'There is no such camera. It may have been removed.', 'unknown_guest_feed');
    // Two tabs, or a second press: each would make its own overlay.
    if (finishing) return sendError(reply, 409, 'The first scene is being set up already. Wait a moment.', 'first_start_busy');
    finishing = true;
    try {
      const obs = obsOf(services);
      if ((feed || template) && !obs) return await sendError(reply, 503, `${VIDEO_CAP} is switched off.`, 'obs_unavailable');
      let placed: FirstScene | null = null;
      if (feed && obs) {
        placed = await putCameraInFirstScene(obs, { profileId, slot: feed.slot, name: feed.name });
        // Names only, as for an overlay.
        audit(services, req, 'obs.camera', `"${feed.name}" is in scene "${placed.scene}"`.slice(0, 400));
      }
      let overlay: StudioOverlay | null = null;
      let scene = placed?.scene ?? null;
      if (template && obs) {
        const studio = studioOf(services);
        if (!studio) throw new StudioUnavailable('Overlays are switched off on this server.');
        const caller = studioCallerFor(studio, req);
        const before = saved().overlay;
        if (before?.template === template) overlay = await readStudioOverlay(studio, caller, before.id);
        if (!overlay) {
          const id = await makeFirstOverlay(studio, req, template);
          services.repos.settings.set(FIRST_START_SETTING, { ...saved(), overlay: { id, template } });
          overlay = await readStudioOverlay(studio, caller, id);
        }
        if (!overlay) throw new StudioUnavailable("The new overlay can't be read right now. Try again in a moment.");
        const added = await addOverlayToScene(obs, studio.config.port, overlay, placed?.scene);
        scene = added.scene;
        audit(services, req, 'obs.overlay', `"${overlay.name}" added to scene "${added.scene}" as "${added.source}"`.slice(0, 400));
      }
      services.repos.settings.set(FIRST_START_SETTING, { state: 'done' });
      audit(services, req, 'first-start', 'done');
      return await reply.send({ state: 'done', scene, camera: feed?.name ?? null, overlay: overlay?.name ?? null } satisfies FirstStartFinishResponse);
    } catch (err) {
      // Every sentence is Relay's own: none repeats an address or what the engine said.
      if (err instanceof TemplateNotFound) return sendError(reply, 404, err.message, 'template_not_found');
      if (err instanceof StudioUnavailable) return sendError(reply, 503, err.message, 'studio_unavailable');
      if (err instanceof OverlayHasNoPage) return sendError(reply, 409, err.message, 'overlay_no_page');
      if (err instanceof ObsWsUnavailable) return sendError(reply, 503, err.message, 'obs_unavailable');
      if (err instanceof SceneNotFound) return sendError(reply, 409, 'There is no scene to put it in yet. Add one in the Studio.', 'scene_not_found');
      if (err instanceof ObsWsRefused) return sendError(reply, 502, `${VIDEO_CAP} could not set up the first scene. Try again in a moment.`, 'obs_refused');
      throw err;
    } finally {
      finishing = false;
    }
  });
}
