// Relay Max: the Studio's overlays in the video engine (docs/relay-pro/OBS.md → Overlays in the
// Switcher). Both run on this server beside Relay, so Relay does what a person otherwise does by
// hand with a copied address: it reads an overlay's address and size from the Studio and makes a
// browser source for it in a scene of the engine.
//
// The address the engine is given is always `http://127.0.0.1:<the Studio's own port>/o/…`, written
// here from a constant and the supervisor's port: the engine's browser draws nothing at Relay's
// own https address (a self-signed certificate), and it runs on this machine. Only the path and
// the query of what the Studio answered are used, never its host.
//
// THE ADDRESS HOLDS THE OVERLAY'S KEY. It goes from the Studio to the engine through this file and
// nowhere else: it is never logged, never part of an error, and never in what the routes answer.
//
// Every source Relay makes carries the overlay's id in its own settings (VIDEO_OVERLAY_MARK). By
// that mark Relay finds it again: to not add an overlay twice, to use one source in several
// scenes, and to give a source the overlay's address again after its key, its name or the Studio's
// port changed (repairOverlaySources). A source without the mark is a person's own and is never
// changed.

import crypto from 'node:crypto';
import http from 'node:http';
import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { VIDEO_OVERLAY_MARK, type VideoOverlay } from '../../../shared/video-overlays.js';
import type { AppServices } from '../services.js';
import { STUDIO_PREFIX } from './config.js';
import { IDENTITY_HEADER } from './identity.js';
import { studioOf, type Studio } from './index.js';
import { obsOf, type Obs } from './obs.js';
import { OBS_STATUS, ObsWsRefused, withObsWs, type ObsAsk } from './obs-ws.js';

/** The only host the engine is ever given for an overlay. */
const LOOPBACK = '127.0.0.1';
const STUDIO_TIMEOUT_MS = 5000;
const STUDIO_MAX_BYTES = 2 * 1024 * 1024;
/** An overlay's id as the Studio makes them (`ovl_` and a ULID); nothing else is ever put in a path. */
export const OVERLAY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** The most overlays listed: more than a Studio holds in practice. */
const MAX_OVERLAYS = 400;
/** The most browser sources of the engine that are looked at. */
const MAX_INPUTS = 300;
const BROWSER_SOURCE = 'browser_source';

// ---------------------------------------------------------------------------
// The Studio, asked by Relay itself over loopback
// ---------------------------------------------------------------------------

/** The Studio could not be asked (off, not running, no answer). Words for a person; never an address. */
export class StudioUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudioUnavailable';
  }
}

/** Who asks the Studio: the headers of one GET at `path` (the signed identity and how it came in). */
export type StudioCaller = (path: string) => Record<string, string>;

/** The signed-in person of `req` asks: the Studio checks what they may read, as on /studio/. */
export function studioCallerFor(studio: Studio, req: Pick<FastifyRequest, 'user' | 'authSession' | 'ip' | 'protocol' | 'host'>): StudioCaller {
  return (path) => ({
    ...studio.identity.headersFor({ user: req.user, authSession: req.authSession, method: 'GET' }, path),
    'x-forwarded-for': req.ip,
    'x-forwarded-proto': req.protocol,
    'x-forwarded-host': req.host,
    'x-forwarded-prefix': STUDIO_PREFIX,
  });
}

/** Relay itself asks, with nobody signed in (the repair): read-only, as a Relay token with `studio:read` would. */
export function studioCallerForRelay(studio: Studio): StudioCaller {
  return (path) => ({
    ...(studio.identity.headersForToken?.({ id: 'relay-video-overlays', name: 'Relay (video)', level: 'read' }, 'GET', path) ?? {}),
    'x-forwarded-for': LOOPBACK,
    'x-forwarded-proto': 'http',
    'x-forwarded-host': `${LOOPBACK}:${studio.config.port}`,
    'x-forwarded-prefix': STUDIO_PREFIX,
  });
}

/** One GET of the Studio's API, straight to its port. Resolves with the status and the JSON it answered (null when it is none). */
function studioGet(studio: Studio, caller: StudioCaller, path: string): Promise<{ status: number; json: unknown }> {
  if (!studio.config.enabled) return Promise.reject(new StudioUnavailable('Overlays are switched off on this server.'));
  if (studio.status().state !== 'running') return Promise.reject(new StudioUnavailable("Overlays aren't running right now. Try again in a moment."));
  const headers = caller(path);
  if (!headers[IDENTITY_HEADER]) return Promise.reject(new StudioUnavailable('Relay could not sign the request.'));
  const down = (): StudioUnavailable => new StudioUnavailable("Overlays can't be reached right now. Try again in a moment.");
  return new Promise((resolve, reject) => {
    const req = http.request({ host: LOOPBACK, port: studio.config.port, method: 'GET', path, agent: false, timeout: STUDIO_TIMEOUT_MS, headers: { accept: 'application/json', ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > STUDIO_MAX_BYTES) req.destroy(new Error('too long'));
        else chunks.push(c);
      });
      res.on('end', () => {
        let json: unknown = null;
        try {
          json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          // not JSON: the status says what it is
        }
        resolve({ status: res.statusCode ?? 0, json });
      });
      res.on('error', () => reject(down()));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    // Never the error's own text: nothing of the request is repeated.
    req.on('error', () => reject(down()));
    req.end();
  });
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const size = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 16384 ? v : null);

/** One canvas of an overlay as the Studio has it. `target` and the scenes' targets hold the key. */
interface OverlayCanvas {
  id: string;
  width: number | null;
  height: number | null;
  /** The path and query of its page (`/o/<name>?key=…`): what comes after the origin. */
  target: string;
  /** The same for each scene a source can stay on (`…&scene=<id>`). */
  scenes: string[];
}

/** An overlay as the Studio has it now. Holds its key (in the targets): never log it, never send it on. */
export interface StudioOverlay {
  id: string;
  name: string;
  canvases: OverlayCanvas[];
}

/** `/o/…?…` of an address the Studio gave, or null when it is not an overlay's page. The host is dropped. */
function targetOf(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    return u.pathname.startsWith('/o/') ? `${u.pathname}${u.search}` : null;
  } catch {
    return null;
  }
}

function readCanvases(json: unknown): OverlayCanvas[] {
  const urls = isObject(json) && Array.isArray(json.urls) ? json.urls : [];
  const out: OverlayCanvas[] = [];
  for (const u of urls) {
    if (!isObject(u)) continue;
    const target = targetOf(u.url);
    if (!target) continue;
    const scenes = (Array.isArray(u.scenes) ? u.scenes : []).map((s) => (isObject(s) ? targetOf(s.url) : null)).filter((t): t is string => t !== null);
    out.push({ id: typeof u.canvas === 'string' ? u.canvas : '', width: size(u.width), height: size(u.height), target, scenes });
  }
  return out;
}

/** The canvas the engine's scenes get: the first landscape one, else the first there is. */
function landscapeOf(canvases: readonly OverlayCanvas[]): OverlayCanvas | null {
  return canvases.find((c) => c.width !== null && c.height !== null && c.width >= c.height) ?? canvases[0] ?? null;
}

/**
 * The overlay with this id, read from the Studio: null when there is none (it was deleted).
 * Asked by its id only: a name in its place is not taken, though the Studio would look one up.
 */
export async function readStudioOverlay(studio: Studio, caller: StudioCaller, id: string): Promise<StudioOverlay | null> {
  if (!OVERLAY_ID_RE.test(id)) return null;
  const about = await studioGet(studio, caller, `/api/v1/overlays/${id}`);
  if (about.status === 404) return null;
  if (about.status !== 200 || !isObject(about.json)) throw new StudioUnavailable(about.status === 403 ? 'You may not read overlays.' : 'Overlays answered with something Relay can\'t read.');
  if (about.json.id !== id || typeof about.json.slug !== 'string') return null;
  const urls = await studioGet(studio, caller, `/api/v1/overlays/${id}/url`);
  if (urls.status === 404) return null;
  if (urls.status !== 200) throw new StudioUnavailable(urls.status === 403 ? 'You may not read overlays.' : 'Overlays answered with something Relay can\'t read.');
  return { id, name: about.json.slug, canvases: readCanvases(urls.json) };
}

/** A template version's size is asked once and kept this long: the list is then one request, not one per overlay. */
const SIZE_KEPT_MS = 10 * 60_000;
const sizes = new WeakMap<Studio, Map<string, { width: number | null; height: number | null; at: number }>>();

/** Every overlay of the Studio, by name, with the size the engine would get. No address, no key. */
export async function listStudioOverlays(studio: Studio, caller: StudioCaller, now: () => number = Date.now): Promise<VideoOverlay[]> {
  const found: { id: string; name: string; template: string }[] = [];
  let cursor = '';
  while (found.length < MAX_OVERLAYS) {
    const page = await studioGet(studio, caller, `/api/v1/overlays?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    if (page.status !== 200 || !isObject(page.json) || !Array.isArray(page.json.items)) throw new StudioUnavailable(page.status === 403 ? 'You may not read overlays.' : 'Overlays answered with something Relay can\'t read.');
    for (const item of page.json.items) {
      if (!isObject(item) || typeof item.id !== 'string' || !OVERLAY_ID_RE.test(item.id) || typeof item.slug !== 'string') continue;
      const t = isObject(item.template) ? item.template : {};
      found.push({ id: item.id, name: item.slug, template: `${String(t.id)}@${String(t.version)}` });
    }
    if (typeof page.json.next !== 'string' || !page.json.next) break;
    cursor = page.json.next;
  }
  const list = found.slice(0, MAX_OVERLAYS);
  // An overlay's size is its template version's, and it comes with the addresses: asked once per
  // template version (a few at a time, each one short loopback request), then kept for a while.
  const kept = sizes.get(studio) ?? new Map<string, { width: number | null; height: number | null; at: number }>();
  sizes.set(studio, kept);
  for (const [key, value] of kept) if (now() - value.at >= SIZE_KEPT_MS) kept.delete(key);
  const ask = [...new Map(list.filter((o) => !kept.has(o.template)).map((o) => [o.template, o])).values()];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < ask.length; i = next++) {
      const o = ask[i]!;
      const urls = await studioGet(studio, caller, `/api/v1/overlays/${o.id}/url`);
      if (urls.status !== 200) continue;
      const canvas = landscapeOf(readCanvases(urls.json));
      kept.set(o.template, { width: canvas?.width ?? null, height: canvas?.height ?? null, at: now() });
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, ask.length) }, worker));
  return list.map((o) => ({ id: o.id, name: o.name, width: kept.get(o.template)?.width ?? null, height: kept.get(o.template)?.height ?? null, updatedAt: null }));
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

/** The scene asked for is not one of the engine's (landscape) scenes. */
export class SceneNotFound extends Error {
  constructor() {
    super('No such scene');
    this.name = 'SceneNotFound';
  }
}

/** The overlay has no page to show (its template has no canvas the Studio gave an address for). */
export class OverlayHasNoPage extends Error {
  constructor() {
    super('This overlay has no page to show yet.');
    this.name = 'OverlayHasNoPage';
  }
}

const loopbackUrl = (port: number, target: string): string => `http://${LOOPBACK}:${port}${target}`;

/** What says which page of an overlay an address is: its canvas and the scene it stays on. Never the key or the name. */
function shapeOf(target: string): string {
  try {
    const q = new URL(target, 'http://relay.invalid').searchParams;
    return `${q.get('canvas') ?? ''}\n${q.get('scene') ?? ''}`;
  } catch {
    return '\n';
  }
}

interface BrowserInput {
  name: string;
  /** The overlay's id Relay wrote on it, or null: not one Relay made. */
  mark: string | null;
  url: string;
}

/** The engine's browser sources, each with its mark and its address. */
async function browserInputs(ask: ObsAsk): Promise<BrowserInput[]> {
  const list = (await ask('GetInputList')).inputs;
  const out: BrowserInput[] = [];
  for (const input of Array.isArray(list) ? list : []) {
    if (!isObject(input) || typeof input.inputName !== 'string') continue;
    if (input.inputKind !== BROWSER_SOURCE && input.unversionedInputKind !== BROWSER_SOURCE) continue;
    if (out.length >= MAX_INPUTS) break;
    let settings: unknown;
    try {
      settings = (await ask('GetInputSettings', { inputName: input.inputName })).inputSettings;
    } catch (err) {
      if (err instanceof ObsWsRefused) continue; // removed meanwhile
      throw err;
    }
    const s = isObject(settings) ? settings : {};
    const mark = s[VIDEO_OVERLAY_MARK];
    out.push({ name: input.inputName, mark: typeof mark === 'string' && OVERLAY_ID_RE.test(mark) ? mark : null, url: typeof s.url === 'string' ? s.url : '' });
  }
  return out;
}

/** Whether a person's own source (no mark) shows this very page of the overlay, at whatever address. */
function showsPage(url: string, target: string): boolean {
  try {
    const have = new URL(url);
    const want = new URL(target, 'http://relay.invalid');
    return have.pathname === want.pathname && shapeOf(`${have.pathname}${have.search}`) === shapeOf(target);
  } catch {
    return false;
  }
}

export interface AddedToScene {
  result: 'added' | 'already';
  scene: string;
  source: string;
}

/**
 * Puts the overlay into a scene of the engine as a browser source at its own size, on top:
 * `scene` when given (one of the engine's landscape scenes, by its name; SceneNotFound otherwise),
 * else the scene that is on air. If the scene has it already nothing is added. A source Relay made
 * for this overlay in another scene is used again here, not made a second time.
 */
export function addOverlayToScene(obs: Obs, studioPort: number, overlay: StudioOverlay, scene?: string): Promise<AddedToScene> {
  // One at a time: two people (or two tabs) adding the same overlay at once would each see it isn't
  // there yet, and it would be there twice.
  const before = adding.get(obs) ?? Promise.resolve();
  const mine = before.then(() => addNow(obs, studioPort, overlay, scene));
  adding.set(obs, mine.then(() => undefined, () => undefined));
  return mine;
}
/** The add that is running or waiting last, for each engine; it never rejects. */
const adding = new WeakMap<Obs, Promise<void>>();

async function addNow(obs: Obs, studioPort: number, overlay: StudioOverlay, scene?: string): Promise<AddedToScene> {
  const canvas = landscapeOf(overlay.canvases);
  if (!canvas) throw new OverlayHasNoPage();
  const url = loopbackUrl(studioPort, canvas.target);
  return withObsWs(obs, async (ask) => {
    // The engine's own list of its landscape scenes. A vertical scene can have the same name as
    // one of these, so from here on the scene is named by the id this list gave, where it gave one.
    const listed = await ask('GetSceneList');
    const scenes = (Array.isArray(listed.scenes) ? listed.scenes : []).filter(isObject);
    const wanted = scene ?? (typeof listed.currentProgramSceneName === 'string' ? listed.currentProgramSceneName : '');
    const found = scenes.find((s) => s.sceneName === wanted);
    if (!found || typeof found.sceneName !== 'string') throw new SceneNotFound();
    const sceneName = found.sceneName;
    const inScene = typeof found.sceneUuid === 'string' && found.sceneUuid ? { sceneUuid: found.sceneUuid } : { sceneName };

    const itemList = (await ask('GetSceneItemList', inScene)).sceneItems;
    const items = (Array.isArray(itemList) ? itemList : []).filter(isObject);
    const here = new Set(items.map((i) => i.sourceName).filter((n): n is string => typeof n === 'string'));
    const inputs = await browserInputs(ask);
    const mine = inputs.find((i) => i.mark === overlay.id);
    // Relay's own source keeps the overlay's address as it is now (its key may have changed).
    if (mine && mine.url !== url) await ask('SetInputSettings', { inputName: mine.name, inputSettings: { url }, overlay: true });
    if (mine && here.has(mine.name)) return { result: 'already', scene: sceneName, source: mine.name };
    const byHand = inputs.find((i) => i.mark === null && here.has(i.name) && showsPage(i.url, canvas.target));
    if (byHand) return { result: 'already', scene: sceneName, source: byHand.name };

    let source: string;
    let sceneItemId: unknown;
    if (mine) {
      source = mine.name;
      sceneItemId = (await ask('CreateSceneItem', { ...inScene, sourceName: source, sceneItemEnabled: true })).sceneItemId;
    } else {
      let width = canvas.width;
      let height = canvas.height;
      if (width === null || height === null) {
        // A template that names no size fills the picture.
        const video = await ask('GetVideoSettings').catch(() => ({}) as Record<string, unknown>);
        width = size(video.baseWidth) ?? 1920;
        height = size(video.baseHeight) ?? 1080;
      }
      const inputSettings = { url, width, height, [VIDEO_OVERLAY_MARK]: overlay.id };
      // A name is one source's in the whole engine: taken by something else, the next one is tried.
      for (let n = 1; ; n++) {
        source = n === 1 ? `Overlay: ${overlay.name}` : `Overlay: ${overlay.name} ${n}`;
        try {
          sceneItemId = (await ask('CreateInput', { ...inScene, inputName: source, inputKind: BROWSER_SOURCE, inputSettings, sceneItemEnabled: true })).sceneItemId;
          break;
        } catch (err) {
          if (!(err instanceof ObsWsRefused) || err.code !== OBS_STATUS.alreadyExists || n >= 9) throw err;
        }
      }
    }
    // On top: above everything the scene had. The engine puts a new source there by itself; this
    // makes sure of it, and a "no" to it leaves the source where it is.
    if (typeof sceneItemId === 'number' && items.length > 0) {
      await ask('SetSceneItemIndex', { ...inScene, sceneItemId, sceneItemIndex: items.length }).catch((err: unknown) => {
        if (!(err instanceof ObsWsRefused)) throw err;
      });
    }
    return { result: 'added', scene: sceneName, source };
  });
}

/**
 * Gives every source Relay made (the mark) the address its overlay has now, where it differs: after
 * a new key, another name, or another port of the Studio. Only the address is set; the rest of the
 * source's settings stay. A source without the mark is never touched, and neither is one whose
 * overlay is gone or can't be read right now. Resolves with how many were changed.
 */
export async function repairOverlaySources(obs: Obs, studioPort: number, overlayOf: (id: string) => Promise<StudioOverlay | null>): Promise<number> {
  const marked = (await withObsWs(obs, browserInputs)).filter((i) => i.mark !== null);
  const changes: { name: string; url: string }[] = [];
  const known = new Map<string, StudioOverlay | null>();
  for (const input of marked) {
    const id = input.mark!;
    if (!known.has(id)) known.set(id, await overlayOf(id));
    const overlay = known.get(id);
    if (!overlay) continue; // deleted: the source is left as it is
    // The same page it shows now (its canvas, the scene it stays on), else the one Relay would add.
    let have = '\n';
    try {
      const u = new URL(input.url);
      have = shapeOf(`${u.pathname}${u.search}`);
    } catch {
      // an address that can't be read gets the overlay's own
    }
    const targets = overlay.canvases.flatMap((c) => [c.target, ...c.scenes]);
    const target = targets.find((t) => shapeOf(t) === have) ?? landscapeOf(overlay.canvases)?.target;
    if (!target) continue;
    const url = loopbackUrl(studioPort, target);
    if (url !== input.url) changes.push({ name: input.name, url });
  }
  if (changes.length === 0) return 0;
  let done = 0;
  await withObsWs(obs, async (ask) => {
    for (const c of changes) {
      try {
        // `overlay: true`: laid over the settings it has, so nothing else of the source changes.
        await ask('SetInputSettings', { inputName: c.name, inputSettings: { url: c.url }, overlay: true });
        done++;
      } catch (err) {
        if (!(err instanceof ObsWsRefused)) throw err; // removed meanwhile: nothing to repair
      }
    }
  });
  return done;
}

// ---------------------------------------------------------------------------
// When the repair runs
// ---------------------------------------------------------------------------

/** A repair that failed (the Studio or the engine was not there yet) is tried again no sooner than this. */
export const REPAIR_RETRY_MS = 30_000;
/** With nothing having happened, the sources are looked at this often all the same. */
export const REPAIR_EVERY_MS = 10 * 60_000;
/** After the Studio's overlays changed: once it has said everything it has to say. */
export const REPAIR_SOON_MS = 2000;

export interface VideoOverlayRepair {
  /** Runs the repair now, unless one is running; resolves when it is over. Tests. */
  now(): Promise<void>;
  stop(): void;
}

/**
 * Keeps Relay's own overlay sources at their overlays' addresses, with no timer of its own:
 * - when the engine becomes ready (a start, a restart: its saved scenes may hold an old address);
 * - when the overlays the Studio shares through Relay's hub change (a new key, another name: the
 *   Studio says so within a second, and what it says is compared here by a hash, never kept);
 * - and every REPAIR_EVERY_MS for whatever neither of those shows (an overlay the Studio shares
 *   with no app), on the engine's health read that happens anyway.
 * Nothing here throws, waits on a show, or logs an address.
 */
export function watchVideoOverlays(services: AppServices, opts: { now?: () => number; log?: Pick<Logger, 'info' | 'debug'> } = {}): VideoOverlayRepair {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? services.log.child({ mod: 'obs' });
  let stopped = false;
  let wasReady = false;
  let due = false;
  let lastTry = -Infinity;
  let lastDone = -Infinity;
  let running: Promise<void> | null = null;
  let soon: NodeJS.Timeout | null = null;
  let shared = '';

  const ready = (): boolean => {
    const status = obsOf(services)?.status();
    return status?.enabled === true && status.state === 'running';
  };

  const run = (): Promise<void> => {
    if (running) return running;
    const obs = obsOf(services);
    const studio = studioOf(services);
    if (stopped || !obs || !studio?.config.enabled) return Promise.resolve();
    lastTry = now();
    due = false;
    const caller = studioCallerForRelay(studio);
    running = repairOverlaySources(obs, studio.config.port, (id) => readStudioOverlay(studio, caller, id))
      .then((changed) => {
        lastDone = now();
        if (changed > 0) log.info({ sources: changed }, 'overlay sources in the Switcher were given their overlays\' addresses again');
      })
      .catch((err: unknown) => {
        // Tried again on a later health read. The reason is one of this file's own sentences.
        due = true;
        log.debug({ reason: err instanceof Error ? err.name : 'error' }, 'overlay sources could not be checked now');
      })
      .finally(() => {
        running = null;
      });
    return running;
  };

  const look = (): void => {
    if (stopped) return;
    const is = ready();
    if (is && !wasReady) due = true;
    wasReady = is;
    if (!is) return;
    if ((due || now() - lastDone >= REPAIR_EVERY_MS) && now() - lastTry >= REPAIR_RETRY_MS) void run();
  };
  obsOf(services)?.onHealth(look);

  /** What the Studio shares of its overlays, as one hash: it changes when a key or a name does. */
  const sharedNow = (): string => {
    const hash = crypto.createHash('sha256');
    try {
      for (const app of services.apps.list()) for (const r of app.resources) if (r.type === 'overlay') hash.update(`${r.id}\n${r.url ?? ''}\n`);
    } catch {
      // no registry (a tool, a test)
    }
    return hash.digest('base64');
  };
  const off = services.bus.on('apps-changed', () => {
    if (stopped) return;
    const next = sharedNow();
    if (next === shared) return;
    shared = next;
    due = true;
    if (soon || !ready()) return;
    soon = setTimeout(() => {
      soon = null;
      if (!stopped && ready()) void run();
    }, REPAIR_SOON_MS);
    soon.unref();
  });

  return {
    now: () => run(),
    stop() {
      stopped = true;
      if (soon) clearTimeout(soon);
      off();
    },
  };
}
