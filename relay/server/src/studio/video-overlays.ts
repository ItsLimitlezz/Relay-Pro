// Relay Max: the Studio's overlays in the video engine (docs/relay-pro/OBS.md → Overlays in
// OBS). Both run on this server beside Relay, so Relay does what a person otherwise does by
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
// It also says where each overlay is in the scene on Program, and puts one on air or takes it off
// there (the Studio's right column), and makes an overlay from a template for the person who asks.
//
// Every source Relay makes carries the overlay's id in its own settings (VIDEO_OVERLAY_MARK). By
// that mark Relay finds it again: to not add an overlay twice, to use one source in several
// scenes, and to give a source the overlay's address again after its key, its name or the Studio's
// port changed (repairOverlaySources). A source without the mark is a person's own and is never
// changed.
//
// AN ENGINE WITH AN OVERLAY SOURCE OF ITS OWN (kind OVERLAY_SOURCE_KIND; docs/relay-pro/OBS.md) is
// given the overlay's id and nothing else: that source asks Relay for the address itself
// (overlay-render.ts), so a new key, name or port is no business of the repair. Such a source counts
// as its overlay by the id in its settings, whoever made it. A browser source with Relay's mark, made
// by an engine from before, still counts too: it is used and repaired as ever, never swapped or
// made a second time. An engine that doesn't list the kind gets browser sources, as always.

import crypto from 'node:crypto';
import http from 'node:http';
import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import {
  OVERLAY_SOURCE_KIND,
  VIDEO_OVERLAY_MARK,
  type VideoOverlay,
  type VideoOverlayHideResponse,
  type VideoOverlayOnProgram,
  type VideoOverlayShowResponse,
  type VideoOverlayTemplate,
} from '../../../shared/video-overlays.js';
import { overlaySourceName } from '../../../shared/source-names.js';
import { maxTemplateText } from '../max-words.js';
import type { AppServices } from '../services.js';
import { STUDIO_PREFIX } from './config.js';
import { IDENTITY_HEADER } from './identity.js';
import { studioOf, type Studio } from './index.js';
import { obsOf, type Obs } from './obs.js';
import { readObsWs } from './obs-kept.js';
import { OBS_STATUS, ObsWsRefused, withObsWs, type ObsAsk } from './obs-ws.js';
import { startSettings } from './overlay-start.js';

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

/** Who asks the Studio: the headers of one request at `path`, a GET unless said (the signed identity and how it came in). */
export type StudioCaller = (path: string, method?: 'GET' | 'POST') => Record<string, string>;

/** The signed-in person of `req` asks: the Studio checks what they may read, as on /studio/. */
export function studioCallerFor(studio: Studio, req: Pick<FastifyRequest, 'user' | 'authSession' | 'ip' | 'protocol' | 'host'>): StudioCaller {
  return (path, method = 'GET') => ({
    ...studio.identity.headersFor({ user: req.user, authSession: req.authSession, method }, path),
    'x-forwarded-for': req.ip,
    'x-forwarded-proto': req.protocol,
    'x-forwarded-host': req.host,
    'x-forwarded-prefix': STUDIO_PREFIX,
  });
}

/** Relay itself asks, with nobody signed in (the repair, the engine's own sources): read-only, as a Relay token with `studio:read` would. The Studio counts requests by `id`. */
export function studioCallerForRelay(studio: Studio, id = 'relay-video-overlays'): StudioCaller {
  return (path) => ({
    ...(studio.identity.headersForToken?.({ id, name: 'Relay (video)', level: 'read' }, 'GET', path) ?? {}),
    'x-forwarded-for': LOOPBACK,
    'x-forwarded-proto': 'http',
    'x-forwarded-host': `${LOOPBACK}:${studio.config.port}`,
    'x-forwarded-prefix': STUDIO_PREFIX,
  });
}

/** One GET of the Studio's API, straight to its port. Resolves with the status and the JSON it answered (null when it is none). */
const studioGet = (studio: Studio, caller: StudioCaller, path: string): Promise<{ status: number; json: unknown }> => studioAsk(studio, caller, path);

/** One request of the Studio's API with these headers: a POST of `body` when there is one, else a GET. */
function studioAsk(studio: Studio, caller: StudioCaller, path: string, body?: unknown, more: Record<string, string> = {}): Promise<{ status: number; json: unknown }> {
  if (!studio.config.enabled) return Promise.reject(new StudioUnavailable('Overlays are switched off on this server.'));
  if (studio.status().state !== 'running') return Promise.reject(new StudioUnavailable("Overlays aren't running right now. Try again in a moment."));
  const method = body === undefined ? 'GET' : 'POST';
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const headers: Record<string, string> = { ...caller(path, method), ...more, ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}) };
  if (!headers[IDENTITY_HEADER]) return Promise.reject(new StudioUnavailable('Relay could not sign the request.'));
  const down = (): StudioUnavailable => new StudioUnavailable("Overlays can't be reached right now. Try again in a moment.");
  return new Promise((resolve, reject) => {
    const req = http.request({ host: LOOPBACK, port: studio.config.port, method, path, agent: false, timeout: STUDIO_TIMEOUT_MS, headers: { accept: 'application/json', ...headers } }, (res) => {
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
    req.end(payload ?? undefined);
  });
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const size = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 16384 ? v : null);

/** One canvas of an overlay as the Studio has it. `target` and the scenes' targets hold the key. */
export interface OverlayCanvas {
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
  /** Why it can't draw at all, in words for a person; else null. */
  problem: string | null;
}

/** What the Studio says of an overlay whose template is gone or can't run: such an overlay draws nothing, anywhere. */
function problemOf(status: unknown): string | null {
  if (status === 'template-missing') return "It can't be shown: its template isn't installed any more. Install the template again, or make a new overlay from another one.";
  if (status === 'template-unusable') return "It can't be shown: its template can't run with these settings. Open the overlay with Edit to see what is wrong.";
  return null;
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
  const canvases = await readOverlayCanvases(studio, caller, id);
  return canvases && { id, name: about.json.slug, canvases, problem: problemOf(about.json.status) };
}

/** An overlay's canvases with their addresses (they hold its key), in its template's order; null when there is no such overlay. */
export async function readOverlayCanvases(studio: Studio, caller: StudioCaller, id: string): Promise<OverlayCanvas[] | null> {
  if (!OVERLAY_ID_RE.test(id)) return null;
  const urls = await studioGet(studio, caller, `/api/v1/overlays/${id}/url`);
  if (urls.status === 404) return null;
  if (urls.status !== 200) throw new StudioUnavailable(urls.status === 403 ? 'You may not read overlays.' : 'Overlays answered with something Relay can\'t read.');
  return readCanvases(urls.json);
}

/** An overlay as the Studio's list has it. */
export interface StudioItem {
  id: string;
  name: string;
  /** Goes up with every change of it: its key, its name, its settings, its template. */
  rev: number;
  /** `<id>@<version>`. */
  template: string;
  problem: string | null;
}

/** The Studio's overlays, at most `max`. No address, no key. */
export async function listStudioItems(studio: Studio, caller: StudioCaller, max: number): Promise<StudioItem[]> {
  const found: StudioItem[] = [];
  let cursor = '';
  while (found.length < max) {
    const page = await studioGet(studio, caller, `/api/v1/overlays?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    if (page.status !== 200 || !isObject(page.json) || !Array.isArray(page.json.items)) throw new StudioUnavailable(page.status === 403 ? 'You may not read overlays.' : 'Overlays answered with something Relay can\'t read.');
    for (const item of page.json.items) {
      if (!isObject(item) || typeof item.id !== 'string' || !OVERLAY_ID_RE.test(item.id) || typeof item.slug !== 'string') continue;
      const t = isObject(item.template) ? item.template : {};
      found.push({ id: item.id, name: item.slug, rev: typeof item.rev === 'number' ? item.rev : 0, template: `${String(t.id)}@${String(t.version)}`, problem: problemOf(item.status) });
    }
    if (typeof page.json.next !== 'string' || !page.json.next) break;
    cursor = page.json.next;
  }
  return found.slice(0, max);
}

/** A template version's size is asked once and kept this long: the list is then one request, not one per overlay. */
const SIZE_KEPT_MS = 10 * 60_000;
const sizes = new WeakMap<Studio, Map<string, { width: number | null; height: number | null; at: number }>>();

/** An overlay as the list has it, before the engine is asked where it is. */
export type ListedOverlay = Omit<VideoOverlay, 'onProgram'>;

/** Every overlay of the Studio, by name, with the size the engine would get. No address, no key. */
export async function listStudioOverlays(studio: Studio, caller: StudioCaller, now: () => number = Date.now): Promise<ListedOverlay[]> {
  const list = await listStudioItems(studio, caller, MAX_OVERLAYS);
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
  return list.map((o) => ({ id: o.id, name: o.name, width: kept.get(o.template)?.width ?? null, height: kept.get(o.template)?.height ?? null, updatedAt: null, problem: o.problem }));
}

/** A template's id as packages have them ("com.example.clock"); nothing else is ever put in a path. */
export const TEMPLATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
/** The most templates offered. */
const MAX_TEMPLATES = 400;
/** A template's picture, as the Studio's API has it: only such a path is passed on to a page. */
const PREVIEW_RE = /^\/api\/v1\/templates\/[A-Za-z0-9._~%-]+\/versions\/[A-Za-z0-9._~%+-]+\/previews\/[A-Za-z0-9._~%/-]+$/;

/** The templates the Studio offers for a new overlay (not those an admin hid from that list), by name. */
export async function listStudioTemplates(studio: Studio, caller: StudioCaller): Promise<VideoOverlayTemplate[]> {
  const out: VideoOverlayTemplate[] = [];
  let cursor = '';
  while (out.length < MAX_TEMPLATES) {
    const page = await studioGet(studio, caller, `/api/v1/templates?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    if (page.status !== 200 || !isObject(page.json) || !Array.isArray(page.json.items)) throw new StudioUnavailable(page.status === 403 ? 'You may not read templates.' : 'Overlays answered with something Relay can\'t read.');
    for (const t of page.json.items) {
      if (!isObject(t) || typeof t.id !== 'string' || !TEMPLATE_ID_RE.test(t.id) || t.hidden === true) continue;
      const preview = Array.isArray(t.previews) ? t.previews.find((p): p is string => typeof p === 'string' && PREVIEW_RE.test(p) && !p.includes('..')) : undefined;
      out.push({
        id: t.id,
        name: typeof t.name === 'string' && t.name.trim() ? t.name.trim().slice(0, 120) : t.id,
        description: typeof t.description === 'string' ? maxTemplateText(t.description).trim().slice(0, 400) : '',
        // Through Relay's own address, where the person is signed in.
        preview: preview ? `${STUDIO_PREFIX}${preview}` : null,
      });
    }
    if (typeof page.json.next !== 'string' || !page.json.next) break;
    cursor = page.json.next;
  }
  return out.slice(0, MAX_TEMPLATES).sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

/** The Studio would not make the overlay: why, in Relay's own words. */
export class OverlayNotMade extends Error {
  constructor(
    readonly reason: 'name-taken' | 'template-gone' | 'forbidden' | 'refused',
    message: string,
  ) {
    super(message);
    this.name = 'OverlayNotMade';
  }
}

/**
 * Makes an overlay from the newest installed version of a template, with the settings a new one
 * starts with (overlay-start.ts), as the signed-in person: the Studio checks what they may do and
 * writes them in its own audit log. `name` is an overlay's name already (videoOverlayName).
 * Resolves with the overlay.
 */
export async function createStudioOverlay(studio: Studio, caller: StudioCaller, template: string, name: string, timeZone?: string): Promise<{ id: string; name: string }> {
  const gone = (): OverlayNotMade => new OverlayNotMade('template-gone', 'That template is not installed any more. Choose another one.');
  if (!TEMPLATE_ID_RE.test(template)) throw gone();
  const about = await studioGet(studio, caller, `/api/v1/templates/${encodeURIComponent(template)}`);
  if (about.status === 404) throw gone();
  if (about.status !== 200 || !isObject(about.json) || typeof about.json.latest !== 'string') throw new StudioUnavailable('Overlays answered with something Relay can\'t read.');
  // A change made for a signed-in person carries the token the Studio gives for that session, the
  // same as its own pages send.
  const session = await studioGet(studio, caller, '/api/v1/auth/session');
  const csrf = isObject(session.json) && typeof session.json.csrf === 'string' ? session.json.csrf : '';
  if (session.status !== 200 || !csrf) throw new StudioUnavailable('Overlays answered with something Relay can\'t read.');
  const made = await studioAsk(studio, caller, '/api/v1/overlays', { slug: name, template: { id: template, version: about.json.latest }, settings: startSettings(template, timeZone) }, { 'x-skp-csrf': csrf });
  if (made.status === 201 && isObject(made.json) && typeof made.json.id === 'string' && OVERLAY_ID_RE.test(made.json.id)) return { id: made.json.id, name };
  if (made.status === 409) throw new OverlayNotMade('name-taken', `There is already an overlay called "${name}". Choose another name.`);
  if (made.status === 403) throw new OverlayNotMade('forbidden', 'You may not make overlays.');
  throw new OverlayNotMade('refused', 'The overlay could not be made from this template. Try another template, or make it on the Templates page.');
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

export const loopbackUrl = (port: number, target: string): string => `http://${LOOPBACK}:${port}${target}`;

/** What says which page of an overlay an address is: its canvas and the scene it stays on. Never the key or the name. */
function shapeOf(target: string): string {
  try {
    const q = new URL(target, 'http://relay.invalid').searchParams;
    return `${q.get('canvas') ?? ''}\n${q.get('scene') ?? ''}`;
  } catch {
    return '\n';
  }
}

/** The overlay's page as `url` shows it now (its canvas, the scene it stays on) at today's address, else the one Relay would add; null when it has none. */
function sameShape(overlay: StudioOverlay, url: string): string | null {
  let have = '\n';
  try {
    const u = new URL(url);
    have = shapeOf(`${u.pathname}${u.search}`);
  } catch {
    // an address that can't be read gets the overlay's own
  }
  const targets = overlay.canvases.flatMap((c) => [c.target, ...c.scenes]);
  return targets.find((t) => shapeOf(t) === have) ?? landscapeOf(overlay.canvases)?.target ?? null;
}

/** A source of the engine that shows an overlay, or may: a browser source, or one of the engine's own Overlay kind. */
interface OverlayInput {
  name: string;
  /** The engine's own Overlay kind: it has an overlay's id, and no address. */
  own: boolean;
  /** The overlay's id: Relay's mark on a browser source it made, or the one an Overlay source is set to. Null: neither. */
  mark: string | null;
  /** A browser source's address; '' for an Overlay source. */
  url: string;
  /** The canvas an Overlay source is set to; '' for the first landscape one, and for a browser source. */
  canvas: string;
  /** How large a browser source's page is; null where its settings don't say (the engine's default), and for an Overlay source. */
  width: number | null;
  height: number | null;
}

/** Whether this engine has an Overlay source of its own. One from before it says no by not listing it. */
async function hasOverlayKind(ask: ObsAsk): Promise<boolean> {
  try {
    const kinds = (await ask('GetInputKindList', { unversioned: true })).inputKinds;
    return Array.isArray(kinds) && kinds.includes(OVERLAY_SOURCE_KIND);
  } catch (err) {
    if (err instanceof ObsWsRefused) return false;
    throw err;
  }
}

/** The engine's browser and Overlay sources (or those of them named in `only`), each with the overlay it is for. */
async function overlayInputs(ask: ObsAsk, only?: ReadonlySet<string>): Promise<OverlayInput[]> {
  const list = (await ask('GetInputList')).inputs;
  const out: OverlayInput[] = [];
  for (const input of Array.isArray(list) ? list : []) {
    if (!isObject(input) || typeof input.inputName !== 'string') continue;
    const is = (kind: string): boolean => input.inputKind === kind || input.unversionedInputKind === kind;
    const own = is(OVERLAY_SOURCE_KIND);
    if (!own && !is(BROWSER_SOURCE)) continue;
    if (only && !only.has(input.inputName)) continue;
    if (out.length >= MAX_INPUTS) break;
    let settings: unknown;
    try {
      settings = (await ask('GetInputSettings', { inputName: input.inputName })).inputSettings;
    } catch (err) {
      if (err instanceof ObsWsRefused) continue; // removed meanwhile
      throw err;
    }
    const s = isObject(settings) ? settings : {};
    const mark = own ? s.overlay_id : s[VIDEO_OVERLAY_MARK];
    out.push({
      name: input.inputName,
      own,
      mark: typeof mark === 'string' && OVERLAY_ID_RE.test(mark) ? mark : null,
      url: !own && typeof s.url === 'string' ? s.url : '',
      canvas: own && typeof s.canvas === 'string' ? s.canvas : '',
      width: own ? null : size(s.width),
      height: own ? null : size(s.height),
    });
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
 * Puts the overlay into a scene of the engine, on top, as the engine's own Overlay source where it
 * has one, else as a browser source at the overlay's own size:
 * `scene` when given (one of the engine's landscape scenes, by its name; SceneNotFound otherwise),
 * else the scene that is on air. If the scene has it already nothing is added. A source Relay made
 * for this overlay in another scene is used again here, not made a second time.
 */
export function addOverlayToScene(obs: Obs, studioPort: number, overlay: StudioOverlay, scene?: string): Promise<AddedToScene> {
  return oneAtATime(obs, () => addNow(obs, studioPort, overlay, scene));
}

/**
 * One change of the engine's overlays at a time: two people (or two tabs) adding the same overlay at
 * once would each see it isn't there yet, and it would be there twice.
 */
function oneAtATime<T>(obs: Obs, work: () => Promise<T>): Promise<T> {
  const before = changing.get(obs) ?? Promise.resolve();
  const mine = before.then(work);
  changing.set(obs, mine.then(() => undefined, () => undefined));
  return mine;
}
/** The change that is running or waiting last, for each engine; it never rejects. */
const changing = new WeakMap<Obs, Promise<void>>();

interface SceneItem {
  id: number | null;
  source: string;
  enabled: boolean;
  locked: boolean;
  /** Where it is and how large, as another item can be given it; null when the engine didn't say. */
  place: Record<string, unknown> | null;
}

interface OpenScene {
  name: string;
  /** How the engine is told which scene: by its id where its list gave one. */
  inScene: { sceneUuid: string } | { sceneName: string };
  /** Bottom first, as the engine lists them. */
  items: SceneItem[];
}

const PLACE = ['positionX', 'positionY', 'alignment', 'rotation', 'scaleX', 'scaleY', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom', 'cropToBounds'];
const BOUNDS = ['boundsType', 'boundsAlignment', 'boundsWidth', 'boundsHeight'];

/** What of an item's place the engine takes back as it gave it. Bounds only where it has some: the engine says 0 by 0 for none, and refuses that. */
function placeOf(transform: unknown): Record<string, unknown> | null {
  if (!isObject(transform)) return null;
  const keys = typeof transform.boundsType === 'string' && transform.boundsType !== 'OBS_BOUNDS_NONE' ? [...PLACE, ...BOUNDS] : PLACE;
  return Object.fromEntries(keys.filter((k) => k in transform).map((k) => [k, transform[k]]));
}

/** One of the engine's landscape scenes with what is in it: `scene`, or the one on Program. */
async function openScene(ask: ObsAsk, scene?: string): Promise<OpenScene> {
  // The engine's own list of its landscape scenes. A vertical scene can have the same name as
  // one of these, so from here on the scene is named by the id this list gave, where it gave one.
  const listed = await ask('GetSceneList');
  const scenes = (Array.isArray(listed.scenes) ? listed.scenes : []).filter(isObject);
  const wanted = scene ?? (typeof listed.currentProgramSceneName === 'string' ? listed.currentProgramSceneName : '');
  const found = scenes.find((s) => s.sceneName === wanted);
  if (!found || typeof found.sceneName !== 'string') throw new SceneNotFound();
  const inScene = typeof found.sceneUuid === 'string' && found.sceneUuid ? { sceneUuid: found.sceneUuid } : { sceneName: found.sceneName };
  const itemList = (await ask('GetSceneItemList', inScene)).sceneItems;
  const items = (Array.isArray(itemList) ? itemList : [])
    .filter(isObject)
    .map((i) => ({
      id: typeof i.sceneItemId === 'number' ? i.sceneItemId : null,
      source: typeof i.sourceName === 'string' ? i.sourceName : '',
      enabled: i.sceneItemEnabled !== false,
      locked: i.sceneItemLocked === true,
      place: placeOf(i.sceneItemTransform),
    }));
  return { name: found.sceneName, inScene, items };
}

async function addNow(obs: Obs, studioPort: number, overlay: StudioOverlay, scene?: string): Promise<AddedToScene> {
  const canvas = landscapeOf(overlay.canvases);
  if (!canvas) throw new OverlayHasNoPage();
  return withObsWs(obs, async (ask) => {
    const open = await openScene(ask, scene);
    const here = new Set(open.items.map((i) => i.source));
    const own = await hasOverlayKind(ask);
    const inputs = await overlayInputs(ask);
    const byHand = inputs.find((i) => !i.own && i.mark === null && here.has(i.name) && showsPage(i.url, canvas.target));
    return putInScene(ask, studioPort, overlay, canvas, open, inputs, own, byHand?.name ?? null);
  });
}

/** The picture templates are drawn for. A smaller one (a chat column, a counter) is a part of it. */
const FRAME = { width: 1920, height: 1080 };

/**
 * Where a new overlay goes in the engine's picture. The engine puts a new source at the top left,
 * one to one: right where the picture is as large as the frame templates are drawn for, and null
 * says so. A smaller picture (1280x720 on a server without a graphics card) would lose what is at
 * the right and at the bottom of the overlay, and a larger one would not be filled. There that frame
 * is fitted into the picture, as a camera is, and the overlay keeps its place and its share of it.
 */
export function overlayPlace(overlay: { width: number | null; height: number | null }, picture: { width: number; height: number }): { positionX: number; positionY: number; scaleX: number; scaleY: number } | null {
  const width = Math.max(overlay.width ?? 0, FRAME.width);
  const height = Math.max(overlay.height ?? 0, FRAME.height);
  const scale = Math.min(picture.width / width, picture.height / height);
  const positionX = (picture.width - width * scale) / 2;
  const positionY = (picture.height - height * scale) / 2;
  return scale === 1 && positionX === 0 && positionY === 0 ? null : { positionX, positionY, scaleX: scale, scaleY: scale };
}

/** For a request whose refusal leaves the source where the engine put it; a broken link still ends the work. */
function tolerate(err: unknown): void {
  if (!(err instanceof ObsWsRefused)) throw err;
}

/**
 * The overlay into this open scene, unless a source for it or `instead` (a person's own browser
 * source) is there. `own`: the engine has an Overlay source of its own, and a new one is of that kind.
 * `replaces`: an item of the scene this one is there for from now on. It goes where that one is:
 * as large, right above it, and locked if that one is.
 */
async function putInScene(ask: ObsAsk, studioPort: number, overlay: StudioOverlay, canvas: OverlayCanvas, open: OpenScene, inputs: readonly OverlayInput[], own: boolean, instead: string | null, replaces: SceneItem | null = null): Promise<AddedToScene> {
  const url = loopbackUrl(studioPort, canvas.target);
  const { name: sceneName, inScene, items } = open;
  // The source for it that is here already, else one from another scene. An Overlay source somebody
  // set to another canvas (a tall one) is this overlay where it is, and isn't taken from there; one
  // left in an engine without the kind draws nothing and doesn't count.
  const ones = inputs.filter((i) => i.mark === overlay.id && (own || !i.own));
  const mine =
    ones.find((i) => items.some((item) => item.source === i.name)) ?? ones.find((i) => i.own && (i.canvas === '' || i.canvas === canvas.id)) ?? ones.find((i) => !i.own);
  // A browser source Relay made keeps the overlay's address as it is now (its key may have changed).
  if (mine && !mine.own && mine.url !== url) await ask('SetInputSettings', { inputName: mine.name, inputSettings: { url }, overlay: true });
  if (mine && items.some((i) => i.source === mine.name)) return { result: 'already', scene: sceneName, source: mine.name };
  if (instead) return { result: 'already', scene: sceneName, source: instead };

  const video = await ask('GetVideoSettings').catch(() => ({}) as Record<string, unknown>);
  const picture = { width: size(video.baseWidth) ?? FRAME.width, height: size(video.baseHeight) ?? FRAME.height };
  // A template that names no size: a browser source for it is made as large as the picture.
  const sized = canvas.width !== null && canvas.height !== null;
  const { width, height } = sized ? canvas : picture;
  const place = replaces?.place ?? (sized || (mine?.own ?? own) ? overlayPlace(canvas, picture) : null);
  // One that has to be put in its place is seen once it is there: the scene may be on air.
  const sceneItemEnabled = place === null;

  let source: string;
  let sceneItemId: unknown;
  if (mine) {
    source = mine.name;
    sceneItemId = (await ask('CreateSceneItem', { ...inScene, sourceName: source, sceneItemEnabled })).sceneItemId;
  } else {
    // An engine's own Overlay source is told which overlay, and never an address.
    const inputKind = own ? OVERLAY_SOURCE_KIND : BROWSER_SOURCE;
    const inputSettings = own ? { overlay_id: overlay.id } : { url, width, height, [VIDEO_OVERLAY_MARK]: overlay.id };
    // A name is one source's in the whole engine: taken by something else, the next one is tried.
    for (let n = 1; ; n++) {
      source = overlaySourceName(overlay.name, n);
      try {
        sceneItemId = (await ask('CreateInput', { ...inScene, inputName: source, inputKind, inputSettings, sceneItemEnabled })).sceneItemId;
        break;
      } catch (err) {
        if (!(err instanceof ObsWsRefused) || err.code !== OBS_STATUS.alreadyExists || n >= 9) throw err;
      }
    }
  }
  const item = { ...inScene, sceneItemId };
  if (place) await ask('SetSceneItemTransform', { ...item, sceneItemTransform: place }).catch(tolerate);
  // On top: above everything the scene had. The engine puts a new source there by itself; this
  // makes sure of it.
  const above = replaces ? items.indexOf(replaces) + 1 : items.length;
  if (items.length > 0) await ask('SetSceneItemIndex', { ...item, sceneItemIndex: above }).catch(tolerate);
  if (replaces?.locked) await ask('SetSceneItemLocked', { ...item, sceneItemLocked: true }).catch(tolerate);
  if (!sceneItemEnabled) await ask('SetSceneItemEnabled', { ...item, sceneItemEnabled: true });
  return { result: 'added', scene: sceneName, source };
}

// ---------------------------------------------------------------------------
// On air, and off
// ---------------------------------------------------------------------------

/** An overlay as it is looked for in a scene: by Relay's mark, and by its name for a source a person made. */
type Wanted = Pick<StudioOverlay, 'id'> & { name: string | null };

/** The page a browser source shows, when it is an overlay's: its name, and whether it is the overlay half's own address on this machine. */
function pageOf(url: string, studioPort: number): { name: string; local: boolean } | null {
  try {
    const u = new URL(url);
    const name = /^\/o\/([^/]+)\/?$/.exec(u.pathname)?.[1];
    if (!name) return null;
    return { name: decodeURIComponent(name), local: u.protocol === 'http:' && (u.hostname === LOOPBACK || u.hostname === 'localhost') && u.port === String(studioPort) };
  } catch {
    return null;
  }
}

/**
 * The items of an open scene that show this overlay, bottom first. `draws` is false for a person's
 * own source at any other address, and for an Overlay source in an engine that has no such kind (`own`).
 */
function itemsOf(open: OpenScene, inputs: readonly OverlayInput[], studioPort: number, overlay: Wanted, own: boolean): (SceneItem & { draws: boolean })[] {
  const by = new Map(inputs.map((i) => [i.name, i]));
  return open.items.flatMap((item) => {
    const input = by.get(item.source);
    if (!input) return [];
    if (input.own || input.mark !== null) return input.mark === overlay.id ? [{ ...item, draws: own || !input.own }] : [];
    const page = pageOf(input.url, studioPort);
    return page && page.name === overlay.name ? [{ ...item, draws: page.local }] : [];
  });
}

function onProgramOf(items: readonly { enabled: boolean; draws: boolean }[]): VideoOverlayOnProgram {
  if (items.some((i) => i.enabled && i.draws)) return 'on-air';
  if (items.some((i) => i.enabled)) return 'not-drawing';
  return items.length > 0 ? 'hidden' : 'absent';
}

/** The scene that is on Program, and where each of these overlays is in it. Only the browser sources of that scene are looked at. */
export function overlaysOnProgram<T extends ListedOverlay>(obs: Obs, studioPort: number, overlays: readonly T[]): Promise<{ scene: string; overlays: (T & { onProgram: VideoOverlayOnProgram })[] }> {
  return readObsWs(obs, async (ask) => {
    const open = await openScene(ask);
    const inputs = open.items.length > 0 ? await overlayInputs(ask, new Set(open.items.map((i) => i.source))) : [];
    // Asked only when it says something: whether an Overlay source that is there can draw.
    const own = inputs.some((i) => i.own) && (await hasOverlayKind(ask));
    return { scene: open.name, overlays: overlays.map((o) => ({ ...o, onProgram: onProgramOf(itemsOf(open, inputs, studioPort, o, own)) })) };
  });
}

/**
 * Puts the overlay on air: visible in the scene that is on Program. In it and hidden, it is shown
 * where it is; not in it, it is added (as addOverlayToScene does). A person's own source for it at
 * an address that can't be relied on to draw here doesn't count: Relay's own is added where that one
 * is, and that one is hidden, so the overlay is there once. Its settings are not touched.
 */
export function showOverlayOnProgram(obs: Obs, studioPort: number, overlay: StudioOverlay): Promise<VideoOverlayShowResponse> {
  return oneAtATime(obs, () =>
    withObsWs(obs, async (ask) => {
      const canvas = landscapeOf(overlay.canvases);
      if (!canvas) throw new OverlayHasNoPage();
      const open = await openScene(ask);
      const own = await hasOverlayKind(ask);
      const inputs = await overlayInputs(ask);
      const items = itemsOf(open, inputs, studioPort, overlay, own);
      const drawing = items.filter((i) => i.draws);
      const on = drawing.find((i) => i.enabled);
      let done: VideoOverlayShowResponse;
      if (on) done = { result: 'already', scene: open.name, source: on.source };
      else if (drawing.length > 0) {
        const top = drawing[drawing.length - 1]!;
        // A browser source Relay made gets the overlay's address as it is now before anyone sees it.
        const input = inputs.find((i) => i.name === top.source);
        const target = input && !input.own && input.mark !== null ? sameShape(overlay, input.url) : null;
        if (input && target && input.url !== loopbackUrl(studioPort, target)) await ask('SetInputSettings', { inputName: input.name, inputSettings: { url: loopbackUrl(studioPort, target) }, overlay: true });
        await ask('SetSceneItemEnabled', { ...open.inScene, sceneItemId: top.id, sceneItemEnabled: true });
        done = { result: 'shown', scene: open.name, source: top.source };
      } else {
        // Where a person put their own, if its page is as large as the overlay: the picture stays the same.
        const asLarge = items.filter((i) => inputs.some((n) => n.name === i.source && n.width !== null && n.width === canvas.width && n.height === canvas.height));
        const replaces = asLarge.findLast((i) => i.enabled) ?? asLarge.at(-1);
        done = await putInScene(ask, studioPort, overlay, canvas, open, inputs, own, null, open.items.find((i) => i.id === replaces?.id) ?? null);
      }
      for (const i of items) if (!i.draws && i.enabled) await ask('SetSceneItemEnabled', { ...open.inScene, sceneItemId: i.id, sceneItemEnabled: false });
      return done;
    }),
  );
}

/**
 * Takes the overlay off air: every item of the Program scene that shows it is hidden, and stays in
 * the scene. `overlay.name` null (the overlay half can't be asked right now): by Relay's mark alone,
 * so an overlay can be taken off air whatever state that half is in.
 */
export function hideOverlayOnProgram(obs: Obs, studioPort: number, overlay: Wanted): Promise<VideoOverlayHideResponse> {
  return oneAtATime(obs, () =>
    withObsWs(obs, async (ask) => {
      const open = await openScene(ask);
      const items = itemsOf(open, await overlayInputs(ask, new Set(open.items.map((i) => i.source))), studioPort, overlay, true);
      const on = items.filter((i) => i.enabled);
      for (const i of on) await ask('SetSceneItemEnabled', { ...open.inScene, sceneItemId: i.id, sceneItemEnabled: false });
      const first = on[on.length - 1] ?? items[items.length - 1];
      return { result: on.length > 0 ? 'hidden' : 'already', scene: open.name, source: first?.source ?? null };
    }),
  );
}

/**
 * Gives every source Relay made (the mark) the address its overlay has now, where it differs: after
 * a new key, another name, or another port of the Studio. Only the address is set; the rest of the
 * source's settings stay. A source without the mark is never touched (the engine's own Overlay
 * sources least of all: they have no address), and neither is one whose
 * overlay is gone or can't be read right now. Resolves with how many were changed.
 */
export async function repairOverlaySources(obs: Obs, studioPort: number, overlayOf: (id: string) => Promise<StudioOverlay | null>): Promise<number> {
  const marked = (await withObsWs(obs, (ask) => overlayInputs(ask))).filter((i) => !i.own && i.mark !== null);
  const changes: { name: string; url: string }[] = [];
  const known = new Map<string, StudioOverlay | null>();
  for (const input of marked) {
    const id = input.mark!;
    if (!known.has(id)) known.set(id, await overlayOf(id));
    const overlay = known.get(id);
    if (!overlay) continue; // deleted: the source is left as it is
    const target = sameShape(overlay, input.url);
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
        if (changed > 0) log.info({ sources: changed }, 'overlay sources in OBS were given their overlays\' addresses again');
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
