// Relay Max: the Studio's overlays, put into OBS by Relay (docs/relay-pro/OBS.md →
// Overlays in OBS). For the Studio's right column (Overlays), the overlay's own page ("Add
// to OBS") and the page of OBS itself.
//
//   GET  /api/system/video/overlays            [admin, operator]  { overlays: [{ id, name, width, height, updatedAt, onProgram, problem }], scene, videoProblem }
//   POST /api/system/video/overlays            [admin, operator]  { template, name } → 201 { overlay, shown, problem }
//   GET  /api/system/video/overlays/templates  [admin, operator]  { templates: [{ id, name, description, preview }] }
//   POST /api/system/video/overlays/:id/add    [admin, operator]  { scene? } → { result: 'added' | 'already', scene, source }
//   POST /api/system/video/overlays/:id/show   [admin, operator]  → { result: 'added' | 'shown' | 'already', scene, source }
//   POST /api/system/video/overlays/:id/hide   [admin, operator]  → { result: 'hidden' | 'already', scene, source }
//
// A signed-in web session, each POST with its CSRF token (http/auth-plugin.ts), never cached. The
// browser names an overlay by its id, a template by its id, and, if it likes, a scene by its name:
// nothing else. Relay's server reads the overlay's address and size from the overlay half itself
// and gives them to the engine over loopback (studio/video-overlays.ts). The address holds the
// overlay's key: no answer here has it, no error repeats it, and nothing is logged of it.
//
// 404 on a Relay without the engine (Relay Pro).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  VIDEO_OVERLAYS_PATH,
  videoOverlayName,
  type VideoOverlayAddResponse,
  type VideoOverlayCreateResponse,
  type VideoOverlayHideResponse,
  type VideoOverlayShowResponse,
  type VideoOverlaysResponse,
  type VideoOverlayTemplatesResponse,
} from '../../../../shared/video-overlays.js';
import { SWITCHER, VIDEO_CAP } from '../../../../shared/words.js';
import type { AppServices } from '../../services.js';
import { obsRoleOf } from '../../studio/identity.js';
import { studioOf, type Studio } from '../../studio/index.js';
import { closeKeptObsWs } from '../../studio/obs-kept.js';
import { overlayRenderOf } from '../../studio/overlay-render.js';
import { obsOf, type Obs } from '../../studio/obs.js';
import { ObsWsRefused, ObsWsUnavailable } from '../../studio/obs-ws.js';
import {
  addOverlayToScene,
  createStudioOverlay,
  hideOverlayOnProgram,
  listStudioOverlays,
  listStudioTemplates,
  OVERLAY_ID_RE,
  OverlayHasNoPage,
  OverlayNotMade,
  overlaysOnProgram,
  readStudioOverlay,
  SceneNotFound,
  showOverlayOnProgram,
  studioCallerFor,
  StudioUnavailable,
  watchVideoOverlays,
  type StudioOverlay,
} from '../../studio/video-overlays.js';
import { audit, requireUser, sendError } from '../guards.js';

const NO_ENGINE = 'This server has no video engine';
const NO_OVERLAY = 'There is no such overlay. It may have been deleted.';

const STUDIO_OFF = 'Overlays are switched off on this server.';
const NO_PROGRAM = `${SWITCHER} has no scene on air. Make a scene first.`;

const noControls = (s: string): boolean => !/[\u0000-\u001f\u007f]/.test(s);
// `sceneUuid` may join `scene` later, to name a scene of the vertical canvas; it is not taken today.
const addBody = z.strictObject({ scene: z.string().min(1).max(256).refine(noControls).optional() });
/** Show and hide take nothing: an address, a size or a setting sent along is refused, not ignored. */
const emptyBody = z.strictObject({});
const createBody = z.strictObject({ template: z.string().min(1).max(200), name: z.string().min(1).max(200), timeZone: z.string().max(64).optional() });

/** Whether this person may use OBS (the roles its page is for: admins and operators). False: answered 403. */
async function mayUseSwitcher(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (req.user && obsRoleOf(req.user) !== null) return true;
  await sendError(reply, 403, `Only administrators and operators can use ${SWITCHER}.`, 'forbidden');
  return false;
}

export function registerVideoOverlayRoutes(app: FastifyInstance, services: AppServices): void {
  // Relay's own overlay sources follow their overlays' addresses (a new key, another port): looked
  // at when the engine becomes ready and when the Studio's overlays change. Nothing without the engine.
  if (obsOf(services)) {
    const repair = watchVideoOverlays(services);
    app.addHook('onClose', async () => {
      repair.stop();
      const obs = obsOf(services);
      if (obs) closeKeptObsWs(obs);
    });
  }

  /** What every route here asks first. Null: answered already. */
  async function open(req: FastifyRequest, reply: FastifyReply): Promise<Obs | null> {
    const obs = obsOf(services);
    if (!obs) {
      await sendError(reply, 404, NO_ENGINE, 'not_found');
      return null;
    }
    if (!(await mayUseSwitcher(req, reply))) return null;
    void reply.header('cache-control', 'no-store');
    return obs;
  }
  const running = (): Studio | null => {
    const studio = studioOf(services);
    return studio?.config.enabled ? studio : null;
  };
  /** One sentence of Relay's own for whatever went wrong: none repeats an address or what the engine said. */
  function refuse(reply: FastifyReply, err: unknown, what: string): FastifyReply {
    if (err instanceof SceneNotFound) return sendError(reply, 409, NO_PROGRAM, 'no_program_scene');
    if (err instanceof StudioUnavailable) return sendError(reply, 503, err.message, 'studio_unavailable');
    if (err instanceof OverlayHasNoPage) return sendError(reply, 409, err.message, 'overlay_no_page');
    if (err instanceof ObsWsUnavailable) return sendError(reply, 503, err.message, 'obs_unavailable');
    return sendError(reply, 502, `${VIDEO_CAP} could not ${what}. Try again.`, 'obs_refused');
  }
  /** On air, and on record by names only. */
  async function show(req: FastifyRequest, obs: Obs, studio: Studio, overlay: StudioOverlay): Promise<VideoOverlayShowResponse> {
    const done = await showOverlayOnProgram(obs, studio.config.port, overlay);
    if (done.result !== 'already') audit(services, req, 'obs.overlay', `"${overlay.name}" put on air in scene "${done.scene}" as "${done.source}"`.slice(0, 400));
    return done;
  }

  app.get(VIDEO_OVERLAYS_PATH, { preHandler: requireUser }, async (req, reply) => {
    const obs = await open(req, reply);
    if (!obs) return reply;
    const studio = running();
    if (!studio) return sendError(reply, 503, STUDIO_OFF, 'studio_unavailable');
    try {
      const listed = await listStudioOverlays(studio, studioCallerFor(studio, req));
      let body: VideoOverlaysResponse;
      try {
        body = { ...(await overlaysOnProgram(obs, studio.config.port, listed)), videoProblem: null };
      } catch (err) {
        // The overlays are there all the same: the page lists them and says what is wrong with video.
        const videoProblem = err instanceof ObsWsUnavailable ? err.message : err instanceof SceneNotFound ? NO_PROGRAM : `${VIDEO_CAP} could not say what is on air. Try again in a moment.`;
        body = { overlays: listed.map((o) => ({ ...o, onProgram: null })), scene: null, videoProblem };
      }
      return await reply.send(body);
    } catch (err) {
      return sendError(reply, 503, err instanceof StudioUnavailable ? err.message : "Overlays can't be read right now.", 'studio_unavailable');
    }
  });

  app.get(`${VIDEO_OVERLAYS_PATH}/templates`, { preHandler: requireUser }, async (req, reply) => {
    if (!(await open(req, reply))) return reply;
    const studio = running();
    if (!studio) return sendError(reply, 503, STUDIO_OFF, 'studio_unavailable');
    try {
      const body: VideoOverlayTemplatesResponse = { templates: await listStudioTemplates(studio, studioCallerFor(studio, req)) };
      return await reply.send(body);
    } catch (err) {
      return sendError(reply, 503, err instanceof StudioUnavailable ? err.message : "Templates can't be read right now.", 'studio_unavailable');
    }
  });

  app.post(VIDEO_OVERLAYS_PATH, { preHandler: requireUser }, async (req, reply) => {
    const obs = await open(req, reply);
    if (!obs) return reply;
    const parsed = createBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Choose a template and give the overlay a name.', 'invalid');
    const name = videoOverlayName(parsed.data.name);
    if (!name) return sendError(reply, 400, 'Give the overlay a name with at least one letter or digit.', 'invalid_name');
    const studio = running();
    if (!studio) return sendError(reply, 503, STUDIO_OFF, 'studio_unavailable');
    const caller = studioCallerFor(studio, req);
    let made: VideoOverlayCreateResponse['overlay'];
    try {
      made = await createStudioOverlay(studio, caller, parsed.data.template, name, parsed.data.timeZone);
    } catch (err) {
      if (err instanceof OverlayNotMade) {
        const [status, code] = { 'name-taken': [409, 'name_taken'], 'template-gone': [404, 'template_not_found'], forbidden: [403, 'forbidden'], refused: [502, 'overlay_not_made'] }[err.reason] as [number, string];
        return sendError(reply, status, err.message, code);
      }
      return sendError(reply, 503, err instanceof StudioUnavailable ? err.message : "Overlays can't be reached right now.", 'studio_unavailable');
    }
    audit(services, req, 'obs.overlay', `"${made.name}" made from template "${parsed.data.template}"`.slice(0, 400));
    overlayRenderOf(services)?.soon(); // the engine is about to be shown it
    // It exists from here on, whatever video says: the answer tells both apart.
    let shown: VideoOverlayShowResponse | null = null;
    let problem: string | null = null;
    try {
      const overlay = await readStudioOverlay(studio, caller, made.id);
      if (overlay?.problem) problem = overlay.problem;
      else if (overlay) shown = await show(req, obs, studio, overlay);
      else problem = NO_OVERLAY;
    } catch (err) {
      problem =
        err instanceof ObsWsUnavailable || err instanceof StudioUnavailable || err instanceof OverlayHasNoPage ? err.message : err instanceof SceneNotFound ? NO_PROGRAM : `${VIDEO_CAP} could not show the overlay.`;
    }
    const body: VideoOverlayCreateResponse = { overlay: made, shown, problem };
    return reply.code(201).send(body);
  });

  app.post(`${VIDEO_OVERLAYS_PATH}/:id/show`, { preHandler: requireUser }, async (req, reply) => {
    const obs = await open(req, reply);
    if (!obs) return reply;
    const id = (req.params as { id?: unknown }).id;
    if (typeof id !== 'string' || !OVERLAY_ID_RE.test(id)) return sendError(reply, 404, NO_OVERLAY, 'overlay_not_found');
    if (!emptyBody.safeParse(req.body ?? {}).success) return sendError(reply, 400, 'Showing an overlay takes nothing but its id.', 'invalid');
    const studio = running();
    if (!studio) return sendError(reply, 503, STUDIO_OFF, 'studio_unavailable');
    try {
      const overlay = await readStudioOverlay(studio, studioCallerFor(studio, req), id);
      if (!overlay) return await sendError(reply, 404, NO_OVERLAY, 'overlay_not_found');
      if (overlay.problem) return await sendError(reply, 409, overlay.problem, 'overlay_cannot_draw');
      return await reply.send(await show(req, obs, studio, overlay));
    } catch (err) {
      return refuse(reply, err, 'show the overlay');
    }
  });

  app.post(`${VIDEO_OVERLAYS_PATH}/:id/hide`, { preHandler: requireUser }, async (req, reply) => {
    const obs = await open(req, reply);
    if (!obs) return reply;
    const id = (req.params as { id?: unknown }).id;
    if (typeof id !== 'string' || !OVERLAY_ID_RE.test(id)) return sendError(reply, 404, NO_OVERLAY, 'overlay_not_found');
    if (!emptyBody.safeParse(req.body ?? {}).success) return sendError(reply, 400, 'Hiding an overlay takes nothing but its id.', 'invalid');
    const studio = studioOf(services);
    if (!studio) return sendError(reply, 503, STUDIO_OFF, 'studio_unavailable');
    try {
      // Off air has to work whatever state the overlay half is in, and for an overlay deleted
      // since: then it is looked for by Relay's own mark alone.
      let overlay: StudioOverlay | null = null;
      let read = true;
      try {
        overlay = await readStudioOverlay(studio, studioCallerFor(studio, req), id);
      } catch (err) {
        if (!(err instanceof StudioUnavailable)) throw err;
        read = false;
      }
      const done: VideoOverlayHideResponse = await hideOverlayOnProgram(obs, studio.config.port, { id, name: overlay?.name ?? null });
      if (done.source === null && read && !overlay) return await sendError(reply, 404, NO_OVERLAY, 'overlay_not_found');
      if (done.result === 'hidden') audit(services, req, 'obs.overlay', `"${overlay?.name ?? done.source}" taken off air in scene "${done.scene}"`.slice(0, 400));
      return await reply.send(done);
    } catch (err) {
      return refuse(reply, err, 'hide the overlay');
    }
  });

  app.post(`${VIDEO_OVERLAYS_PATH}/:id/add`, { preHandler: requireUser }, async (req, reply) => {
    const obs = await open(req, reply);
    if (!obs) return reply;
    const id = (req.params as { id?: unknown }).id;
    if (typeof id !== 'string' || !OVERLAY_ID_RE.test(id)) return sendError(reply, 404, NO_OVERLAY, 'overlay_not_found');
    const parsed = addBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'The body is { "scene": "a scene\'s name" }, or nothing for the scene that is on air.', 'invalid');
    const studio = running();
    if (!studio) return sendError(reply, 503, STUDIO_OFF, 'studio_unavailable');
    try {
      const overlay = await readStudioOverlay(studio, studioCallerFor(studio, req), id);
      if (!overlay) return await sendError(reply, 404, NO_OVERLAY, 'overlay_not_found');
      const done: VideoOverlayAddResponse = await addOverlayToScene(obs, studio.config.port, overlay, parsed.data.scene);
      // Names only: the overlay's, the scene's, the source's.
      if (done.result === 'added') audit(services, req, 'obs.overlay', `"${overlay.name}" added to scene "${done.scene}" as "${done.source}"`.slice(0, 400));
      return await reply.send(done);
    } catch (err) {
      // Every sentence here is Relay's own: none repeats an address or what the engine said.
      if (err instanceof SceneNotFound) return sendError(reply, 404, `${SWITCHER} has no scene with that name. It may have been renamed or removed.`, 'scene_not_found');
      if (err instanceof StudioUnavailable) return sendError(reply, 503, err.message, 'studio_unavailable');
      if (err instanceof OverlayHasNoPage) return sendError(reply, 409, err.message, 'overlay_no_page');
      if (err instanceof ObsWsUnavailable) return sendError(reply, 503, err.message, 'obs_unavailable');
      if (err instanceof ObsWsRefused) return sendError(reply, 502, `${VIDEO_CAP} could not add the overlay. Nothing was changed in the scene.`, 'obs_refused');
      return sendError(reply, 502, `${VIDEO_CAP} could not add the overlay.`, 'obs_refused');
    }
  });
}
