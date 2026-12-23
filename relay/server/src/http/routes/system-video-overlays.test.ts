// Relay Max: the overlays in OBS: the list with where each is on air (GET
// /api/system/video/overlays), "Add to OBS" (POST …/:id/add), on air and off (POST …/:id/show
// and …/:id/hide), one made from a template (GET …/templates, POST), and the repair of the sources
// Relay made. Relay as main() builds it (createServices), with:
// - the real CTD Overlay (../overlay) as the Studio, started by Relay's own supervisor, so the
//   overlay's address, key and size are what the Studio really answers;
// - the engine's obs-websocket played by FakeObs (api/obs-fake) with a small model of scenes and
//   sources behind it, on the port Relay's own CTD OBS service (startTestObs) says is the engine's.
// What is proved here:
// - the browser names an overlay by its id and nothing else; the engine gets
//   `http://127.0.0.1:<the Studio's port>/o/…` with the overlay's key, its size, Relay's mark, on top;
// - a second click adds nothing; another scene gets the same source; a scene that isn't there, an
//   overlay that isn't there, video that isn't running, nobody signed in, no CSRF token and a role
//   OBS is not for are each answered in plain words and change nothing;
// - the overlay's key is in no answer, no audit entry and no log line;
// - after a new key only Relay's own sources are given the new address.
// Nothing leaves this machine. SKIP_STUDIO_E2E=1 skips it; so does an Overlay that isn't beside Relay.

import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import { API_SCOPES, BUILTIN_ONLY_SCOPES, type ApiScope, type Role } from '../../../../shared/types.js';
import { VIDEO_OVERLAY_MARK, VIDEO_OVERLAYS_PATH, type VideoOverlayCreateResponse, type VideoOverlaysResponse, type VideoOverlayTemplatesResponse } from '../../../../shared/video-overlays.js';
import { FakeObs } from '../../api/obs-fake/test-helpers.js';
import { loadConfig } from '../../config.js';
import { logBufferOf } from '../../log-view.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { studioOf, type Studio } from '../../studio/index.js';
import { bindObs } from '../../studio/obs.js';
import { startTestObs, type TestObs } from '../../studio/obs-test-helpers.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { createOverlayRender } from '../../studio/overlay-render.js';
import { Engine } from '../../studio/video-overlays-test-helpers.js';
import { readStudioOverlay, REPAIR_EVERY_MS, repairOverlaySources, studioCallerForRelay, watchVideoOverlays } from '../../studio/video-overlays.js';
import { buildApp } from '../app.js';

const OVERLAY_DIR = path.resolve(process.cwd(), '..', 'overlay');
const skip = process.env.SKIP_STUDIO_E2E === '1' || !fs.existsSync(path.join(OVERLAY_DIR, 'src', 'main.js'));

describe.skipIf(skip)('Relay Max: an overlay of the Studio is put into OBS by Relay', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let relayPort: number;
  let studio: Studio;
  let child: TestObs;
  let fake: FakeObs;
  let engine: Engine;
  let writeToken: string;
  let overlay: { id: string; slug: string };
  let key = '';
  let n = 0;

  const SLUG = 'lower-third';
  const SOURCE = `Overlay: ${SLUG}`;

  /** The Studio's API through Relay, as an app with a Relay token calls it: how the test makes and changes an overlay. */
  async function studioApi(method: string, p: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
    const res = await fetch(`http://127.0.0.1:${relayPort}/api/v1/studio${p}`, {
      method,
      headers: { authorization: `Bearer ${writeToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // not JSON: the text says what it was
    }
    return { status: res.status, json, text };
  }
  /** The overlay's key as the Studio has it now, and the page's path and query the Studio gives for it. */
  async function studioAddress(slug = SLUG): Promise<{ key: string; target: string; width: number; height: number }> {
    const urls = await studioApi('GET', `/overlays/${slug}/url`);
    expect(urls.status, urls.text).toBe(200);
    const first = (urls.json.urls as { url: string; width: number; height: number }[])[0]!;
    const u = new URL(first.url);
    return { key: u.searchParams.get('key') ?? '', target: `${u.pathname}${u.search}`, width: first.width, height: first.height };
  }

  function login(role: Role) {
    const user = services.repos.users.create({ username: `${role}-${n++}`, passwordHash: 'x', role });
    const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    return { user, headers: { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken } };
  }
  const list = (headers: Record<string, string>) => app.inject({ method: 'GET', url: VIDEO_OVERLAYS_PATH, headers });
  const add = (headers: Record<string, string>, id: string, payload: unknown = {}) => app.inject({ method: 'POST', url: `${VIDEO_OVERLAYS_PATH}/${id}/add`, headers, payload: payload as object });
  const show = (headers: Record<string, string>, id: string, payload: unknown = {}) => app.inject({ method: 'POST', url: `${VIDEO_OVERLAYS_PATH}/${id}/show`, headers, payload: payload as object });
  const hide = (headers: Record<string, string>, id: string, payload: unknown = {}) => app.inject({ method: 'POST', url: `${VIDEO_OVERLAYS_PATH}/${id}/hide`, headers, payload: payload as object });
  const make = (headers: Record<string, string>, payload: unknown) => app.inject({ method: 'POST', url: VIDEO_OVERLAYS_PATH, headers, payload: payload as object });
  /** Where the list says an overlay is. */
  const onProgram = async (id: string) => (await list(login('operator').headers)).json<VideoOverlaysResponse>().overlays.find((o) => o.id === id)?.onProgram;
  const lastAudit = () => services.repos.audit.list({ limit: 50 }).find((e) => e.action === 'obs.overlay')?.detail;
  const asked = (type: string): number => fake.requests.filter((r) => r === type).length;
  /** Everything Relay keeps for people to read: its log (Settings › Logs) and the audit trail. */
  const kept = (): string => `${logBufferOf(services)!.tail(5000).join('\n')}\n${JSON.stringify(services.repos.audit.list({ limit: 500 }))}`;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-video-overlays-'));
    fake = new FakeObs('engine', null);
    await fake.ready();
    engine = new Engine();
    fake.respond = engine.respond;
    vi.stubEnv('STUDIO', 'on');
    vi.stubEnv('OVERLAY_DIR', OVERLAY_DIR);
    vi.stubEnv('OVERLAY_PORT', String(await freePort()));
    vi.stubEnv('SKP_STORE', 'json');
    vi.stubEnv('RELAY_PRO_OBS', '');
    const dataDir = path.join(dir, 'data');
    services = await createServices(loadConfig({ DATA_DIR: dataDir, TLS_MODE: 'off', LOG_LEVEL: 'info', RELAY_EDITION: 'max' }));
    // The engine: Relay's own service for it over a child that does nothing, its obs-websocket at the fake.
    child = await startTestObs({ dataDir, webPort: await freePort(), wsPort: fake.port, users: () => services.repos.users.list() });
    bindObs(services, child.obs);
    fake.password = child.obs.wsPassword();
    app = await buildApp(services, null);
    await app.listen({ host: '127.0.0.1', port: 0 });
    relayPort = (app.server.address() as AddressInfo).port;
    studio = studioOf(services)!;
    studio.start();
    await waitFor(() => studio.status().state === 'running', 30_000, 'Overlay to run');

    writeToken = services.repos.apiTokens.create({ name: 'Test', scopes: ['studio:write'] as ApiScope[], createdBy: 'test', profileId: null }).secret;
    const templates = await studioApi('GET', '/templates');
    const template = (templates.json.items as { id: string; latest: string }[])[0]!;
    expect(template, templates.text.slice(0, 200)).toBeTruthy();
    const made = await studioApi('POST', '/overlays', { slug: SLUG, template: { id: template.id, version: template.latest } });
    expect(made.status, made.text).toBe(201);
    overlay = { id: String(made.json.id), slug: SLUG };
    key = (await studioAddress()).key;
    expect(key.length).toBeGreaterThanOrEqual(16);

    engine.inputs.set('Camera', { kind: 'v4l2_input', settings: {} });
    engine.inputs.set('Logo', { kind: 'image_source', settings: { file: '/data/logo.png' } });
    engine.scene('Live', ['Camera', 'Logo']);
    engine.scene('Break', ['Logo']);
    engine.scene('Guests', []);
    engine.scene('Live', ['Camera'], false); // the vertical canvas' scene of the same name: never listed
    engine.scene('Tall only', [], false);
    engine.program = 'Live';
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await studio?.stop();
    await child?.obs.stop();
    await app?.close();
    await fake?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('the list: signed in, admins and operators, never cached; names and sizes, no address and no key', async () => {
    expect((await list({})).statusCode).toBe(401);
    const want = await studioAddress();
    for (const role of ['admin', 'operator'] as const) {
      const res = await list(login(role).headers);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.json<VideoOverlaysResponse>();
      expect(body).toEqual({
        overlays: [{ id: overlay.id, name: SLUG, width: want.width, height: want.height, updatedAt: null, onProgram: 'absent', problem: null }],
        scene: 'Live',
        videoProblem: null,
      });
      expect(res.body).not.toContain(key);
      expect(res.body).not.toMatch(/key=|\/o\/|127\.0\.0\.1|http/);
    }
  });

  it('nobody signed in, no CSRF token, a role OBS is not for: refused, and the engine is never asked', async () => {
    const before = fake.requests.length;
    expect((await add({}, overlay.id)).statusCode).toBe(401);
    const operator = login('operator');
    const noCsrf = await add({ cookie: operator.headers.cookie }, overlay.id);
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json()).toMatchObject({ code: 'csrf' });
    const wrongCsrf = await add({ cookie: operator.headers.cookie, [CSRF_HEADER]: 'x'.repeat(43) }, overlay.id);
    expect(wrongCsrf.statusCode).toBe(403);

    // Relay has no read-only role today (the table takes admin and operator). One that is neither
    // is what a viewer would be: the session's person is read back with that role.
    const viewer = login('operator');
    const get = services.repos.users.get.bind(services.repos.users);
    const spy = vi.spyOn(services.repos.users, 'get').mockImplementation((id: string) => {
      const user = get(id);
      return user && id === viewer.user.id ? ({ ...user, role: 'viewer' } as unknown as typeof user) : user;
    });
    try {
      const listed = await list(viewer.headers);
      expect(listed.statusCode).toBe(403);
      expect(listed.json()).toMatchObject({ code: 'forbidden' });
      expect(listed.body).not.toContain(overlay.id);
      const refused = await add(viewer.headers, overlay.id);
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toEqual({ error: 'Only administrators and operators can use OBS.', code: 'forbidden' });
    } finally {
      spy.mockRestore();
    }
    expect(fake.requests.length).toBe(before);
    expect(engine.inputs.size).toBe(2);
  });

  it('an overlay that does not exist, a name in place of the id, a path in place of the id: 404, and the engine is never asked', async () => {
    const before = fake.requests.length;
    const headers = login('operator').headers;
    for (const id of ['ovl_01ARZ3NDEKTSV4RRFFQ69G5FAV', SLUG, '..%2f..%2fsystem%2finfo', 'a.b', `${overlay.id}%2furl`, 'x'.repeat(65)]) {
      const res = await add(headers, id);
      expect(res.statusCode, id).toBe(404);
      expect(res.json(), id).toEqual({ error: 'There is no such overlay. It may have been deleted.', code: 'overlay_not_found' });
    }
    expect(fake.requests.length).toBe(before);
  });

  it('the body is a scene\'s name or nothing: an address, a path, a size or settings from the browser are refused whole', async () => {
    const before = fake.requests.length;
    const headers = login('admin').headers;
    for (const body of [
      { url: 'http://192.0.2.7/o/evil' },
      { scene: 'Live', url: 'http://192.0.2.7/o/evil' },
      { scene: 'Live', inputSettings: { url: 'http://192.0.2.7/' } },
      { scene: 'Live', width: 10, height: 10 },
      { path: '/o/other' },
      { sceneUuid: 'scene-4' },
      { scene: '' },
      { scene: 7 },
      { scene: 'a\nb' },
      { scene: 'x'.repeat(257) },
    ]) {
      const res = await add(headers, overlay.id, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json(), JSON.stringify(body)).toMatchObject({ code: 'invalid' });
    }
    expect(fake.requests.length).toBe(before);
    expect(engine.inputs.size).toBe(2);
  });

  it('added: to the scene on air, at the Studio\'s own port over loopback http, the overlay\'s size, Relay\'s mark, on top', async () => {
    const want = await studioAddress();
    const res = await add(login('operator').headers, overlay.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({ result: 'added', scene: 'Live', source: SOURCE });
    // The engine was given the address by Relay's server: the Studio's own port, plain http, this machine.
    const input = engine.inputs.get(SOURCE)!;
    expect(input.kind).toBe('browser_source');
    expect(input.settings).toEqual({ url: `http://127.0.0.1:${studio.config.port}${want.target}`, width: want.width, height: want.height, [VIDEO_OVERLAY_MARK]: overlay.id });
    expect(String(input.settings.url)).toContain(`/o/${SLUG}?`);
    expect(String(input.settings.url)).toContain(`key=${key}`);
    // On top of what the scene had; the vertical scene of the same name was not touched.
    expect(engine.named('Live').items.map((i) => i.sourceName)).toEqual(['Camera', 'Logo', SOURCE]);
    expect(engine.scenes.find((s) => s.sceneName === 'Live' && !s.listed)!.items.map((i) => i.sourceName)).toEqual(['Camera']);
    // The answer names the scene and the source, and has no address in it.
    expect(res.body).not.toContain(key);
    expect(res.body).not.toMatch(/key=|\/o\/|127\.0\.0\.1|http/);
    // Who did it is on record, by names only.
    const entry = services.repos.audit.list({ limit: 50 }).find((e) => e.action === 'obs.overlay');
    expect(entry?.detail).toBe(`"${SLUG}" added to scene "Live" as "${SOURCE}"`);
  });

  it('already there: a second click adds nothing and says so', async () => {
    const creates = asked('CreateInput') + asked('CreateSceneItem');
    const audits = services.repos.audit.list({ limit: 500 }).filter((e) => e.action === 'obs.overlay').length;
    const res = await add(login('admin').headers, overlay.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ result: 'already', scene: 'Live', source: SOURCE });
    expect(asked('CreateInput') + asked('CreateSceneItem')).toBe(creates);
    expect(engine.named('Live').items.map((i) => i.sourceName)).toEqual(['Camera', 'Logo', SOURCE]);
    expect([...engine.inputs.keys()]).toEqual(['Camera', 'Logo', SOURCE]);
    expect(services.repos.audit.list({ limit: 500 }).filter((e) => e.action === 'obs.overlay').length).toBe(audits);
  });

  it('a scene picked: the same source is used there, on top, not made a second time', async () => {
    const creates = asked('CreateInput');
    const res = await add(login('operator').headers, overlay.id, { scene: 'Break' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ result: 'added', scene: 'Break', source: SOURCE });
    expect(asked('CreateInput')).toBe(creates);
    expect([...engine.inputs.keys()]).toEqual(['Camera', 'Logo', SOURCE]);
    expect(engine.named('Break').items.map((i) => i.sourceName)).toEqual(['Logo', SOURCE]);
    expect((await add(login('operator').headers, overlay.id, { scene: 'Break' })).json()).toEqual({ result: 'already', scene: 'Break', source: SOURCE });
  });

  it('a scene OBS does not list (renamed, removed, or the vertical canvas\'): 404 in plain words, nothing changed', async () => {
    const before = JSON.stringify(engine.scenes);
    const headers = login('operator').headers;
    for (const scene of ['Gone', 'Tall only', 'live', 'scene-1']) {
      const res = await add(headers, overlay.id, { scene });
      expect(res.statusCode, scene).toBe(404);
      expect(res.json(), scene).toEqual({ error: 'OBS has no scene with that name. It may have been renamed or removed.', code: 'scene_not_found' });
    }
    expect(JSON.stringify(engine.scenes)).toBe(before);
  });

  it('a source a person made by hand for the same overlay counts as there already, and is left as it is', async () => {
    const byHand = { url: `https://overlay.example.com/o/${SLUG}?key=an-old-key-000000`, width: 1280, height: 720, css: 'body { margin: 0 }' };
    engine.inputs.set('My overlay', { kind: 'browser_source', settings: { ...byHand } });
    engine.named('Guests').items.push({ sceneItemId: 900, sourceName: 'My overlay' });
    const res = await add(login('operator').headers, overlay.id, { scene: 'Guests' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ result: 'already', scene: 'Guests', source: 'My overlay' });
    expect(engine.inputs.get('My overlay')!.settings).toEqual(byHand);
    expect(engine.named('Guests').items.map((i) => i.sourceName)).toEqual(['My overlay']);
  });

  it('a name another source has already: the next free one is taken', async () => {
    const other = await studioApi('POST', '/overlays', { slug: 'scores', template: (await studioApi('GET', `/overlays/${SLUG}`)).json.template });
    expect(other.status, other.text).toBe(201);
    engine.inputs.set('Overlay: scores', { kind: 'image_source', settings: {} });
    const res = await add(login('operator').headers, String(other.json.id), { scene: 'Guests' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ result: 'added', scene: 'Guests', source: 'Overlay: scores 2' });
    expect(engine.inputs.get('Overlay: scores 2')!.settings[VIDEO_OVERLAY_MARK]).toBe(other.json.id);
    expect(engine.named('Guests').items.map((i) => i.sourceName)).toEqual(['My overlay', 'Overlay: scores 2']);
  });

  it('added by several people at the same moment: it is there once, and the others are told it is there already', async () => {
    const made = await studioApi('POST', '/overlays', { slug: 'together', template: (await studioApi('GET', `/overlays/${SLUG}`)).json.template });
    expect(made.status, made.text).toBe(201);
    const id = String(made.json.id);
    const sources = new Set(engine.inputs.keys());
    const items = engine.named('Guests').items.length;
    const people = [login('admin').headers, login('operator').headers, login('operator').headers];
    const res = await Promise.all(people.map((headers) => add(headers, id, { scene: 'Guests' })));
    expect(res.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(res.map((r) => r.json().result).sort()).toEqual(['added', 'already', 'already']);
    expect([...engine.inputs.keys()].filter((n) => !sources.has(n))).toEqual(['Overlay: together']);
    expect(engine.named('Guests').items).toHaveLength(items + 1);
    engine.inputs.delete('Overlay: together');
    engine.named('Guests').items.pop();
  });

  it('after a new key: Relay\'s own sources get the new address and nothing else changes; a person\'s source and a deleted overlay\'s are left alone', async () => {
    // A person changed Relay's source since (its size, a style of their own).
    Object.assign(engine.inputs.get(SOURCE)!.settings, { width: 1600, css: 'body { opacity: .9 }' });
    // A source Relay made for an overlay that was deleted since.
    const gone = { url: `http://127.0.0.1:${studio.config.port}/o/gone?key=a-key-of-the-deleted-one`, width: 1920, height: 1080, [VIDEO_OVERLAY_MARK]: 'ovl_01ARZ3NDEKTSV4RRFFQ69G5FAV' };
    engine.inputs.set('Overlay: gone', { kind: 'browser_source', settings: { ...gone } });
    const byHand = { ...engine.inputs.get('My overlay')!.settings };
    const scenes = JSON.stringify(engine.scenes);

    expect((await studioApi('POST', `/overlays/${SLUG}/key/rotate`, {})).status).toBe(200);
    const now = await studioAddress();
    expect(now.key).not.toBe(key);
    const frames = fake.frames.length;

    // Relay asks the Studio in its own name (nobody is signed in when this runs).
    const caller = studioCallerForRelay(studio);
    const changed = await repairOverlaySources(child.obs, studio.config.port, (id) => readStudioOverlay(studio, caller, id));
    expect(changed).toBe(1);
    expect(engine.inputs.get(SOURCE)!.settings).toEqual({ url: `http://127.0.0.1:${studio.config.port}${now.target}`, width: 1600, height: now.height, css: 'body { opacity: .9 }', [VIDEO_OVERLAY_MARK]: overlay.id });
    // Only the address was sent, laid over the settings the source has.
    const sets = fake.frames.slice(frames).map((f) => JSON.parse(f) as { d: { requestType: string; requestData?: Record<string, unknown> } }).filter((f) => f.d.requestType === 'SetInputSettings');
    expect(sets.map((f) => f.d.requestData)).toEqual([{ inputName: SOURCE, inputSettings: { url: `http://127.0.0.1:${studio.config.port}${now.target}` }, overlay: true }]);
    expect(engine.inputs.get('My overlay')!.settings).toEqual(byHand);
    expect(engine.inputs.get('Overlay: gone')!.settings).toEqual(gone);
    expect(JSON.stringify(engine.scenes)).toBe(scenes);
    // Nothing more to do the second time.
    expect(await repairOverlaySources(child.obs, studio.config.port, (id) => readStudioOverlay(studio, caller, id))).toBe(0);
    key = now.key;
  });

  it('the repair runs by itself: when the engine is ready, and later on its health read, with no timer of its own', async () => {
    let clock = 1_000_000;
    const lines: string[] = [];
    const log = { info: (...args: unknown[]) => void lines.push(JSON.stringify(args)), debug: (...args: unknown[]) => void lines.push(JSON.stringify(args)) };
    // An old address in Relay's source, as the engine's saved scenes have after a restart.
    const right = String(engine.inputs.get(SOURCE)!.settings.url);
    engine.inputs.get(SOURCE)!.settings.url = right.replace(key, 'a-key-from-before-0000');
    const watch = watchVideoOverlays(services, { now: () => clock, log: log as never });
    try {
      // The engine is running: its next health read finds that out and the sources are looked at.
      await waitFor(() => engine.inputs.get(SOURCE)!.settings.url === right, 10_000, 'the source to get its address when the engine is ready');
      await watch.now();
      // A new key that nothing told Relay about: not noticed at once…
      expect((await studioApi('POST', `/overlays/${SLUG}/key/rotate`, {})).status).toBe(200);
      const now = await studioAddress();
      await new Promise((r) => setTimeout(r, 400));
      expect(engine.inputs.get(SOURCE)!.settings.url).toBe(right);
      // …but at the next look, which waits for the engine's health read.
      clock += REPAIR_EVERY_MS;
      await waitFor(() => engine.inputs.get(SOURCE)!.settings.url === `http://127.0.0.1:${studio.config.port}${now.target}`, 10_000, 'the source to get the new address');
      await watch.now();
      // What it logs: how many, never an address.
      expect(lines.join('\n')).toContain('"sources":1');
      expect(lines.join('\n')).not.toContain(now.key);
      expect(lines.join('\n')).not.toMatch(/key=|\/o\//);
      key = now.key;
    } finally {
      watch.stop();
    }
  });

  // -- on air and off (the Studio's right column) ---------------------------------------------------

  it('on air and off: one click each way in the scene on Program; hidden, it stays in the scene; both are on record', async () => {
    engine.program = 'Break';
    engine.named('Break').items = engine.named('Break').items.filter((i) => i.sourceName !== SOURCE);
    const headers = login('operator').headers;
    expect(await onProgram(overlay.id)).toBe('absent');

    const first = await show(headers, overlay.id);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json()).toEqual({ result: 'added', scene: 'Break', source: SOURCE });
    expect(engine.named('Break').items.map((i) => i.sourceName)).toEqual(['Logo', SOURCE]);
    expect(await onProgram(overlay.id)).toBe('on-air');
    expect(lastAudit()).toBe(`"${SLUG}" put on air in scene "Break" as "${SOURCE}"`);
    expect((await show(headers, overlay.id)).json()).toEqual({ result: 'already', scene: 'Break', source: SOURCE });

    const off = await hide(headers, overlay.id);
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json()).toEqual({ result: 'hidden', scene: 'Break', source: SOURCE });
    expect(engine.named('Break').items.map((i) => [i.sourceName, i.sceneItemEnabled !== false])).toEqual([['Logo', true], [SOURCE, false]]);
    expect(await onProgram(overlay.id)).toBe('hidden');
    expect(lastAudit()).toBe(`"${SLUG}" taken off air in scene "Break"`);
    expect((await hide(headers, overlay.id)).json()).toEqual({ result: 'already', scene: 'Break', source: SOURCE });

    // Back on: the same item, where it is; nothing is made or moved.
    const creates = asked('CreateInput') + asked('CreateSceneItem') + asked('SetSceneItemIndex');
    expect((await show(headers, overlay.id)).json()).toEqual({ result: 'shown', scene: 'Break', source: SOURCE });
    expect(asked('CreateInput') + asked('CreateSceneItem') + asked('SetSceneItemIndex')).toBe(creates);
    expect(await onProgram(overlay.id)).toBe('on-air');
    // Only the scene on Program was touched.
    expect(engine.named('Live').items.every((i) => i.sceneItemEnabled !== false)).toBe(true);
    for (const res of [first, off]) expect(res.body).not.toMatch(/key=|\/o\/|127\.0\.0\.1|http/);
  });

  it('the address the engine was given is one that answers on this machine with the overlay\'s page', async () => {
    const url = String(engine.inputs.get(SOURCE)!.settings.url);
    expect(url.startsWith(`http://127.0.0.1:${studio.config.port}/o/${SLUG}?`)).toBe(true);
    const page = await fetch(url);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    await page.body?.cancel();
  });

  it('the list follows what is changed elsewhere, over one connection to the engine', async () => {
    await onProgram(overlay.id);
    const before = fake.sockets.length;
    const item = engine.named('Break').items.find((i) => i.sourceName === SOURCE)!;
    item.sceneItemEnabled = false; // somebody hid it in OBS
    expect(await onProgram(overlay.id)).toBe('hidden');
    item.sceneItemEnabled = true;
    expect(await onProgram(overlay.id)).toBe('on-air');
    engine.program = 'Guests'; // somebody changed the scene
    const listed = (await list(login('admin').headers)).json<VideoOverlaysResponse>();
    expect(listed.scene).toBe('Guests');
    expect(listed.overlays.find((o) => o.id === overlay.id)?.onProgram).toBe('not-drawing'); // only 'My overlay', by hand
    expect(fake.sockets.length).toBe(before);
    // The engine went away and came back: the next read opens a new one and answers all the same.
    for (const s of fake.open()) s.terminate();
    await waitFor(() => fake.open().length === 0, 5000, 'the connections to close');
    expect(await onProgram(overlay.id)).toBe('not-drawing');
    expect(fake.sockets.length).toBe(before + 1);
  });

  it('only a source made by hand at the public address is there: it is said not to draw, and Show puts one there that does', async () => {
    const byHand = { ...engine.inputs.get('My overlay')!.settings };
    const headers = login('operator').headers;
    const res = await show(headers, overlay.id);
    expect(res.json()).toEqual({ result: 'added', scene: 'Guests', source: SOURCE });
    // Once on air: Relay's own is visible, the person's is hidden and has kept its settings.
    const guests = () => engine.named('Guests').items.filter((i) => ['My overlay', SOURCE].includes(i.sourceName)).map((i) => [i.sourceName, i.sceneItemEnabled !== false]);
    expect(guests()).toEqual([['My overlay', false], [SOURCE, true]]);
    expect(engine.inputs.get('My overlay')!.settings).toEqual(byHand);
    expect(await onProgram(overlay.id)).toBe('on-air');
    // One made by hand at the overlay half's own address on this machine draws: it counts.
    engine.inputs.get('My overlay')!.settings.url = `http://localhost:${studio.config.port}/o/${SLUG}?key=${key}`;
    engine.named('Guests').items = engine.named('Guests').items.filter((i) => i.sourceName !== SOURCE);
    expect(await onProgram(overlay.id)).toBe('hidden');
    expect((await show(headers, overlay.id)).json()).toEqual({ result: 'shown', scene: 'Guests', source: 'My overlay' });
    expect((await hide(headers, overlay.id)).json()).toEqual({ result: 'hidden', scene: 'Guests', source: 'My overlay' });
    engine.inputs.get('My overlay')!.settings = byHand;
    engine.named('Guests').items.find((i) => i.sourceName === 'My overlay')!.sceneItemEnabled = true;
    engine.program = 'Live';
  });

  it('shown by several people at the same moment: it is there once', async () => {
    const made = await studioApi('POST', '/overlays', { slug: 'at-once', template: (await studioApi('GET', `/overlays/${SLUG}`)).json.template });
    const id = String(made.json.id);
    const res = await Promise.all([login('admin'), login('operator'), login('operator')].map(({ headers }) => show(headers, id)));
    expect(res.map((r) => r.json().result).sort()).toEqual(['added', 'already', 'already']);
    expect(engine.named('Live').items.filter((i) => i.sourceName === 'Overlay: at-once')).toHaveLength(1);
    engine.named('Live').items = engine.named('Live').items.filter((i) => i.sourceName !== 'Overlay: at-once');
    engine.inputs.delete('Overlay: at-once');
    expect((await studioApi('DELETE', '/overlays/at-once')).status).toBe(200);
  });

  it('show and hide: signed in, with the CSRF token, by id, and with nothing else; the engine is never asked otherwise', async () => {
    const { headers } = login('operator');
    await onProgram(overlay.id);
    const before = fake.requests.length;
    for (const act of [show, hide]) {
      expect((await act({}, overlay.id)).statusCode).toBe(401);
      expect((await act({ cookie: headers.cookie }, overlay.id)).json()).toMatchObject({ code: 'csrf' });
      expect((await act(headers, overlay.id, { url: 'http://192.0.2.7/o/evil' })).json()).toMatchObject({ code: 'invalid' });
      expect((await act(headers, overlay.id, { scene: 'Live' })).statusCode).toBe(400);
      for (const id of [SLUG === overlay.id ? 'x' : 'a.b', '..%2f..%2fsystem%2finfo']) expect((await act(headers, id)).statusCode).toBe(404);
    }
    expect((await show(headers, SLUG)).statusCode).toBe(404); // a name in place of the id
    expect(fake.requests.length).toBe(before);
    const gone = await hide(headers, 'ovl_01ARZ3NDEKTSV4RRFFQ69G5FAA');
    expect(gone.statusCode).toBe(404);
    expect(gone.json()).toMatchObject({ code: 'overlay_not_found' });
  });

  it('no scene on Program, a refusal of the engine: said in words, without what the engine said', async () => {
    const headers = login('operator').headers;
    engine.program = '';
    const none = await show(headers, overlay.id);
    expect(none.statusCode).toBe(409);
    expect(none.json()).toEqual({ error: 'OBS has no scene on air. Make a scene first.', code: 'no_program_scene' });
    expect((await list(headers)).json()).toMatchObject({ scene: null, videoProblem: 'OBS has no scene on air. Make a scene first.' });
    engine.program = 'Live';
    fake.respond = (type, d) => (type === 'SetSceneItemEnabled' ? { code: 703 } : engine.respond(type, d));
    const refused = await hide(headers, overlay.id);
    expect(refused.statusCode).toBe(502);
    expect(refused.json()).toEqual({ error: 'Video could not hide the overlay. Try again.', code: 'obs_refused' });
    fake.respond = engine.respond;
  });

  // -- one from a template --------------------------------------------------------------------------

  it('the templates: those offered for a new overlay, by name, with a picture of this origin where there is one', async () => {
    expect((await app.inject({ method: 'GET', url: `${VIDEO_OVERLAYS_PATH}/templates` })).statusCode).toBe(401);
    const { headers } = login('operator');
    const read = async () => (await app.inject({ method: 'GET', url: `${VIDEO_OVERLAYS_PATH}/templates`, headers })).json<VideoOverlayTemplatesResponse>().templates;
    const all = await read();
    expect(all.length).toBeGreaterThan(2);
    expect(all.map((t) => t.name)).toEqual([...all.map((t) => t.name)].sort((a, b) => a.localeCompare(b, 'en')));
    // What they say about themselves is in Relay Max's own words, as in the first-start guide.
    expect(all.find((t) => t.id === 'com.ctd.text-clock')!.description).toContain('from Relay Max');
    expect(all.map((t) => t.description).join('\n')).not.toMatch(/CTD|\bplug-?in|Relay Pro/i);
    const pictured = all.find((t) => t.preview)!;
    expect(pictured.preview).toMatch(/^\/studio\/api\/v1\/templates\/[^/]+\/versions\/[^/]+\/previews\//);
    // It opens at Relay's own address for whoever is signed in, as the page's <img> asks for it.
    const picture = await fetch(`http://127.0.0.1:${relayPort}${pictured.preview}`, { headers: { cookie: headers.cookie } });
    expect(picture.status).toBe(200);
    expect(picture.headers.get('content-type')).toMatch(/^image\//);
    await picture.body?.cancel();
    // One an admin hid from the new-overlay list is not offered here either.
    const admin = services.repos.apiTokens.create({ name: 'Admin', scopes: ['studio:admin'] as ApiScope[], createdBy: 'test', profileId: null }).secret;
    const hidden = (value: boolean) =>
      fetch(`http://127.0.0.1:${relayPort}/api/v1/studio/templates/${all[0]!.id}`, { method: 'PATCH', headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' }, body: JSON.stringify({ hidden: value }) });
    expect((await hidden(true)).status).toBe(200);
    expect((await read()).map((t) => t.id)).not.toContain(all[0]!.id);
    expect((await hidden(false)).status).toBe(200);
  });

  it('an overlay from a template: made as the person who asked, named by them, and on air, in one request', async () => {
    const template = (await studioApi('GET', `/overlays/${SLUG}`)).json.template as { id: string };
    const { headers, user } = login('operator');
    const res = await make(headers, { template: template.id, name: '  Résumé of the Night! ' });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json<VideoOverlayCreateResponse>();
    expect(body).toEqual({ overlay: { id: expect.stringMatching(/^ovl_/), name: 'resume-of-the-night' }, shown: { result: 'added', scene: 'Live', source: 'Overlay: resume-of-the-night' }, problem: null });
    expect(res.body).not.toMatch(/key=|\/o\/|127\.0\.0\.1|http/);
    expect(engine.named('Live').items.at(-1)!.sourceName).toBe('Overlay: resume-of-the-night');
    expect(await onProgram(body.overlay.id)).toBe('on-air');
    const audits = services.repos.audit.list({ limit: 5 }).filter((e) => e.action === 'obs.overlay' && e.username === user.username).map((e) => e.detail);
    expect(audits).toContain(`"resume-of-the-night" made from template "${template.id}"`);

    // The same name again: said, and nothing is made.
    const count = (await list(headers)).json<VideoOverlaysResponse>().overlays.length;
    const taken = await make(headers, { template: template.id, name: 'resume of the night' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toEqual({ error: 'There is already an overlay called "resume-of-the-night". Choose another name.', code: 'name_taken' });
    for (const [payload, status, code] of [
      [{ template: template.id, name: '¡!' }, 400, 'invalid_name'],
      [{ template: template.id }, 400, 'invalid'],
      [{ template: template.id, name: 'x', settings: {} }, 400, 'invalid'],
      [{ template: 'com.example.gone', name: 'x' }, 404, 'template_not_found'],
      [{ template: '../overlays', name: 'x' }, 404, 'template_not_found'],
    ] as const) {
      const no = await make(headers, payload);
      expect([no.statusCode, no.json().code], JSON.stringify(payload)).toEqual([status, code]);
    }
    expect((await make({ cookie: headers.cookie }, { template: template.id, name: 'x' })).statusCode).toBe(403);
    expect((await list(headers)).json<VideoOverlaysResponse>().overlays).toHaveLength(count);

    // Deleted while it is on air: it can still be taken off, by Relay's own mark.
    expect((await studioApi('DELETE', '/overlays/resume-of-the-night')).status).toBe(200);
    expect((await hide(headers, body.overlay.id)).json()).toEqual({ result: 'hidden', scene: 'Live', source: 'Overlay: resume-of-the-night' });
    engine.inputs.delete('Overlay: resume-of-the-night');
    engine.named('Live').items.pop();
  });

  it('a clock from its template: it shows the time of day where the person is, since it is on air at once; one that never says where, this server\'s', async () => {
    const { headers } = login('operator');
    const settings = async (name: string) => (await studioApi('GET', `/overlays/${name}`)).json.settings;
    for (const [name, timeZone, kept] of [
      ['clock-here', 'Europe/Lisbon', { mode: 'time', timezone: 'Europe/Lisbon' }],
      ['clock-unsaid', undefined, { mode: 'time' }],
      ['clock-nowhere', 'Mars/Olympus', { mode: 'time' }],
    ] as const) {
      const res = await make(headers, { template: 'com.ctd.text-clock', name, ...(timeZone ? { timeZone } : {}) });
      expect(res.statusCode, res.body).toBe(201);
      expect(await settings(name)).toEqual(kept);
      expect((await studioApi('DELETE', `/overlays/${name}`)).status).toBe(200);
      engine.inputs.delete(`Overlay: ${name}`);
      engine.named('Live').items.pop();
    }
    expect((await make(headers, { template: 'com.ctd.text-clock', name: 'x', timeZone: 'A'.repeat(65) })).json()).toMatchObject({ code: 'invalid' });
  });

  it('what an engine with an Overlay source of its own reads (studio/overlay-render.ts), from the real Overlay: a new key and a new name are said, another change of it is not', async () => {
    let said = 0;
    const off = services.bus.on('video-overlays-changed', () => void said++);
    const render = createOverlayRender(services, studio, { debug: () => {} }, { lookMs: 300 });
    const template = (await studioApi('GET', `/overlays/${SLUG}`)).json.template;
    const made = await studioApi('POST', '/overlays', { slug: 'read-by-the-engine', template });
    const id = String(made.json.id);
    const mine = async () => (await render.read()).find((o) => o.id === id)!;
    const want = async (slug: string) => {
      const now = await studioAddress(slug);
      return { id, name: slug, problem: null, url: `http://127.0.0.1:${studio.config.port}${now.target}`, width: now.width, height: now.height };
    };
    const flat = (o: Awaited<ReturnType<typeof mine>>) => ({ id: o.id, name: o.name, problem: o.problem, url: o.canvases[0]!.url, width: o.canvases[0]!.width, height: o.canvases[0]!.height });
    try {
      expect(flat(await mine())).toEqual(await want('read-by-the-engine'));
      const release = render.hold();
      await new Promise((r) => setTimeout(r, 700));
      expect(said).toBe(0);
      expect((await studioApi('POST', `/overlays/${id}/key/rotate`, {})).status).toBe(200);
      await waitFor(() => said === 1, 10_000, 'the event for a new key');
      expect(flat(await mine())).toEqual(await want('read-by-the-engine'));
      expect((await studioApi('PATCH', `/overlays/${id}`, { slug: 'read-again' })).status).toBe(200);
      await waitFor(() => said === 2, 10_000, 'the event for a new name');
      expect(flat(await mine())).toEqual(await want('read-again'));
      const before = (await studioApi('GET', `/overlays/${id}`)).json.rev;
      const change = await studioApi('PATCH', `/overlays/${id}`, { role: 'chat-main' });
      expect(change.status, change.text).toBe(200);
      expect(change.json.rev).not.toBe(before);
      await new Promise((r) => setTimeout(r, 1000));
      expect(said).toBe(2);
      release();
    } finally {
      render.stop();
      off();
      await studioApi('DELETE', `/overlays/${id}`);
    }
  }, 60_000);

  it('the overlay\'s key is in nothing Relay keeps: not its log, not the audit trail', async () => {
    const all = kept();
    expect(all).toContain('obs.overlay'); // the audit trail was read
    expect(logBufferOf(services)!.tail(5000).length).toBeGreaterThan(0); // and so was the log
    for (const secret of [key, 'a-key-from-before-0000', 'an-old-key-000000']) expect(all).not.toContain(secret);
    expect(all).not.toMatch(/[?&]key=/);
  });

  it('the overlay half is not running: the list says so, and an overlay can still be taken off air', async () => {
    engine.program = 'Live';
    const headers = login('operator').headers;
    process.kill(studio.status().pid!, 'SIGKILL'); // it restarts by itself, a second later at the earliest
    await waitFor(() => studio.status().state !== 'running', 5000, 'the overlay half to be gone');
    const listed = await list(headers);
    expect(listed.statusCode).toBe(503);
    expect(listed.json()).toMatchObject({ code: 'studio_unavailable' });
    expect((await show(headers, overlay.id)).statusCode).toBe(503);
    expect((await hide(headers, overlay.id)).json()).toEqual({ result: 'hidden', scene: 'Live', source: SOURCE });
    await waitFor(() => studio.status().state === 'running', 30_000, 'the overlay half to run again');
    expect(await onProgram(overlay.id)).toBe('hidden');
  }, 60_000);

  it('video is not running: said plainly, nothing is added, and no address is in the answer', async () => {
    await child.crash();
    const before = fake.requests.length;
    const third = await studioApi('POST', '/overlays', { slug: 'clock', template: (await studioApi('GET', `/overlays/${SLUG}`)).json.template });
    expect(third.status, third.text).toBe(201);
    const res = await add(login('operator').headers, String(third.json.id));
    expect(res.statusCode, res.body).toBe(503);
    expect(res.json()).toEqual({ error: 'Video is not running.', code: 'obs_unavailable' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(fake.requests.length).toBe(before);
    expect(engine.inputs.has('Overlay: clock')).toBe(false);
    // The list still answers: it is the Studio's, and the page can say what is wrong on the click.
    const listed = (await list(login('operator').headers)).json<VideoOverlaysResponse>();
    expect(listed).toMatchObject({ scene: null, videoProblem: 'Video is not running.' });
    expect(listed.overlays.map((o) => o.onProgram)).toEqual(listed.overlays.map(() => null));
    expect((await show(login('operator').headers, overlay.id)).json()).toEqual({ error: 'Video is not running.', code: 'obs_unavailable' });
    // One from a template is made all the same, and the answer says it is not on air.
    const template = (await studioApi('GET', `/overlays/${SLUG}`)).json.template as { id: string };
    const made = await make(login('operator').headers, { template: template.id, name: 'later' });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ overlay: { name: 'later' }, shown: null, problem: 'Video is not running.' });
  });
});

describe('Relay Pro has none of it', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-video-overlays-pro-'));
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', '');
    services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal' }));
    app = await buildApp(services, null);
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('nor what the engine draws from: no such route in the external API, whatever the token', async () => {
    const { secret } = services.repos.apiTokens.create({ name: 'All', scopes: [...API_SCOPES, ...BUILTIN_ONLY_SCOPES], createdBy: 'test', profileId: null });
    const res = await app.inject({ method: 'GET', url: '/api/v1/video/overlays', headers: { authorization: `Bearer ${secret}` } });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'not_found', detail: 'No such endpoint: GET /api/v1/video/overlays' });
  });

  it('every route answers 404 to an admin', async () => {
    const user = services.repos.users.create({ username: 'admin-pro', passwordHash: 'x', role: 'admin' });
    const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    const headers = { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
    const listed = await app.inject({ method: 'GET', url: VIDEO_OVERLAYS_PATH, headers });
    expect(listed.statusCode).toBe(404);
    const added = await app.inject({ method: 'POST', url: `${VIDEO_OVERLAYS_PATH}/ovl_01ARZ3NDEKTSV4RRFFQ69G5FAV/add`, headers, payload: {} });
    expect(added.statusCode).toBe(404);
    for (const [method, url] of [
      ['GET', '/templates'],
      ['POST', ''],
      ['POST', '/ovl_01ARZ3NDEKTSV4RRFFQ69G5FAV/show'],
      ['POST', '/ovl_01ARZ3NDEKTSV4RRFFQ69G5FAV/hide'],
    ] as const) {
      const res = await app.inject({ method, url: `${VIDEO_OVERLAYS_PATH}${url}`, headers, ...(method === 'POST' ? { payload: {} } : {}) });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
  });
});
