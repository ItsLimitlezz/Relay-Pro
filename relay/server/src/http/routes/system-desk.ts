// Relay Max: the Studio's scenes, sources, transitions and sound (shared/desk.ts has the list of
// routes and their shapes; studio/desk.ts does the work). For admins and operators: a signed-in web
// session, every change with its CSRF token (http/auth-plugin.ts) and on the audit trail by names
// only, nothing cached. 404 on a Relay without the engine (Relay Pro).
//
// The page asks for the state about once a second (shared/desk.ts: DESK_POLL_MS). That is answered
// from memory while the engine has not said that something changed.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { GUEST_SLOT_RE } from '../../../../shared/guest-feeds.js';
import { cleanDeskName, DESK_LEVEL_MAX_DB, DESK_LEVEL_MIN_DB, DESK_NAME_MAX, DESK_PATH, DESK_TEXT_MAX, DESK_URL_MAX, type DeskAdd } from '../../../../shared/desk.js';
import { SWITCHER, VIDEO_CAP } from '../../../../shared/words.js';
import type { AppServices } from '../../services.js';
import { createDesk, DeskRefused, type Desk, type DeskDone } from '../../studio/desk.js';
import { obsRoleOf } from '../../studio/identity.js';
import { obsOf, type Obs } from '../../studio/obs.js';
import { OBS_STATUS, ObsWsRefused, ObsWsUnavailable } from '../../studio/obs-ws.js';
import { audit, requireUser, sendError } from '../guards.js';

/** A level that was not moved for this long has come to rest. */
const LEVEL_RESTS_MS = 1000;

const id = z.string().regex(/^[A-Za-z0-9-]{1,64}$/);
const place = z.number().int().min(0).max(999);
const name = z.string().transform((value, ctx) => {
  const clean = cleanDeskName(value);
  if (clean !== null) return clean;
  ctx.addIssue({ code: 'custom', message: `A name has 1 to ${DESK_NAME_MAX} characters.` });
  return z.NEVER;
});
/** http or https, and no name and password in it: what a person pastes from their browser. */
const webAddress = z
  .string()
  .trim()
  .max(DESK_URL_MAX)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && !!url.hostname;
    } catch {
      return false;
    }
  }, 'Enter a web address that starts with https:// or http://.');

const some = <T extends z.ZodRawShape>(shape: T) => z.strictObject(shape).refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change.');
const bodies = {
  scene: z.strictObject({ name }),
  sceneChange: some({ name: name.optional(), to: place.optional() }),
  preview: z.strictObject({ scene: id }),
  take: z.strictObject({ scene: id, transition: z.string().min(1).max(200) }),
  itemChange: some({ shown: z.boolean().optional(), to: place.optional() }),
  sound: some({ levelDb: z.number().min(DESK_LEVEL_MIN_DB).max(DESK_LEVEL_MAX_DB).optional(), muted: z.boolean().optional() }),
  add: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('camera'), slot: z.string().regex(GUEST_SLOT_RE) }),
    z.strictObject({ kind: z.literal('media'), asset: z.string().min(1).max(64), repeat: z.boolean().optional() }),
    z.strictObject({ kind: z.literal('web'), url: webAddress }),
    z.strictObject({ kind: z.literal('text'), text: z.string().max(DESK_TEXT_MAX).refine((t) => t.trim().length > 0, 'Write the text first.') }),
    z.strictObject({ kind: z.literal('colour'), colour: z.string().regex(/^#[0-9a-fA-F]{6}$/) }),
  ]),
};
const sceneParams = z.object({ id });
const itemParams = z.object({ id, item: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });

/** Relay's own words for everything that can go wrong; never what the engine said, which can quote names and settings. */
function problem(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof DeskRefused) return sendError(reply, err.status, err.message, err.code);
  if (err instanceof ObsWsUnavailable) return sendError(reply, 503, err.message, 'obs_unavailable');
  if (err instanceof ObsWsRefused) {
    if (err.code === OBS_STATUS.notReady) return sendError(reply, 503, `${VIDEO_CAP} is starting. Try again in a moment.`, 'obs_unavailable');
    if (err.code === OBS_STATUS.notFound) return sendError(reply, 404, 'That is not there any more. It may have been removed.', 'not_found');
    return sendError(reply, 502, `${VIDEO_CAP} could not do that. Nothing more was changed.`, 'obs_refused');
  }
  throw err;
}

export function registerDeskRoutes(app: FastifyInstance, services: AppServices): void {
  let made: { desk: Desk; obs: Obs } | null = null;
  /** A level still being moved, by person and source: its entry is written once it rests. */
  const moving = new Map<string, { timer: NodeJS.Timeout; write: () => void }>();
  app.addHook('onClose', async () => {
    made?.desk.stop();
    for (const { timer, write } of moving.values()) {
      clearTimeout(timer);
      write();
    }
  });
  const deskOf = (obs: Obs): Desk => {
    if (made?.obs !== obs) {
      made?.desk.stop();
      made = { desk: createDesk(services, obs), obs };
    }
    return made.desk;
  };

  /** The checks and the errors every route here has in common. */
  const route = (work: (desk: Desk, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
    const obs = obsOf(services);
    if (!obs) return reply.code(404).send({ error: 'This server has no video engine', code: 'not_found' });
    if (!req.user || obsRoleOf(req.user) === null) return sendError(reply, 403, `Only administrators and operators can use the ${SWITCHER}.`, 'forbidden');
    void reply.header('cache-control', 'no-store');
    try {
      return await reply.send(await work(deskOf(obs), req, reply));
    } catch (err) {
      if (err instanceof z.ZodError) return sendError(reply, 400, err.issues.find((i) => i.code === 'custom')?.message ?? 'That is not something the Studio can do.', 'invalid');
      return problem(reply, err);
    }
  };
  const opts = { preHandler: requireUser };
  const said = <T extends DeskDone>(req: FastifyRequest, action: string, done: T): Omit<T, 'said'> => {
    const { said: detail, ...rest } = done;
    audit(services, req, action, detail.slice(0, 400));
    return rest;
  };

  app.get(DESK_PATH, opts, route((desk) => desk.state()));
  app.get(`${DESK_PATH}/levels`, opts, route((desk) => desk.levels()));
  app.get(`${DESK_PATH}/sources`, opts, route(async (desk) => desk.sources()));
  app.get(`${DESK_PATH}/scenes/:id/still.jpg`, opts, route(async (desk, req, reply) => {
    const picture = await desk.still(sceneParams.parse(req.params).id);
    void reply.type('image/jpeg');
    return picture;
  }));

  app.post(`${DESK_PATH}/scenes`, opts, route(async (desk, req) => said(req, 'obs.scene', await desk.addScene(bodies.scene.parse(req.body ?? {}).name))));
  app.patch(`${DESK_PATH}/scenes/:id`, opts, route(async (desk, req) => said(req, 'obs.scene', await desk.changeScene(sceneParams.parse(req.params).id, bodies.sceneChange.parse(req.body ?? {}))).state));
  app.delete(`${DESK_PATH}/scenes/:id`, opts, route(async (desk, req) => said(req, 'obs.scene', await desk.removeScene(sceneParams.parse(req.params).id)).state));
  app.post(`${DESK_PATH}/preview`, opts, route(async (desk, req) => said(req, 'obs.preview', await desk.setPreview(bodies.preview.parse(req.body ?? {}).scene)).state));
  app.post(`${DESK_PATH}/take`, opts, route(async (desk, req) => {
    const { scene, transition } = bodies.take.parse(req.body ?? {});
    return said(req, 'obs.take', await desk.take(scene, transition)).state;
  }));
  app.post(`${DESK_PATH}/scenes/:id/items`, opts, route(async (desk, req) => said(req, 'obs.source', await desk.add(sceneParams.parse(req.params).id, bodies.add.parse(req.body ?? {}) as DeskAdd))));
  app.patch(`${DESK_PATH}/scenes/:id/items/:item`, opts, route(async (desk, req) => {
    const at = itemParams.parse(req.params);
    return said(req, 'obs.source', await desk.changeItem(at.id, at.item, bodies.itemChange.parse(req.body ?? {}))).state;
  }));
  app.delete(`${DESK_PATH}/scenes/:id/items/:item`, opts, route(async (desk, req) => {
    const at = itemParams.parse(req.params);
    return said(req, 'obs.source', await desk.removeItem(at.id, at.item)).state;
  }));
  app.patch(`${DESK_PATH}/sound/:id`, opts, route(async (desk, req) => {
    const source = sceneParams.parse(req.params).id;
    const change = bodies.sound.parse(req.body ?? {});
    const done = await desk.setSound(source, change);
    // A slider being moved sends its level several times a second: one entry, with where it came to rest.
    const key = `${req.user?.id} ${source}`;
    const before = moving.get(key);
    if (before) clearTimeout(before.timer);
    const write = (): void => {
      moving.delete(key);
      said(req, 'obs.sound', done);
    };
    if (change.muted !== undefined) {
      before?.write();
      write();
    } else {
      const timer = setTimeout(write, LEVEL_RESTS_MS);
      timer.unref();
      moving.set(key, { timer, write });
    }
    return done.state;
  }));
}
