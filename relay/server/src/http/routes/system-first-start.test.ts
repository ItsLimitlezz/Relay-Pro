// Relay Max: the first-start guide's routes (system-first-start.ts), with the camera's way into the
// first scene (studio/first-scene.ts) and the overlay made from a template (studio/first-overlay.ts).
// Relay as main() builds it, with the real CTD Overlay (../overlay) beside it and the engine's
// obs-websocket played by FakeObs over a small model of scenes and sources.
// SKIP_STUDIO_E2E=1 skips it; so does an Overlay that isn't beside Relay. Nothing leaves this machine.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import { FIRST_START_PATH, type FirstStartTemplatesResponse } from '../../../../shared/first-start.js';
import type { Role } from '../../../../shared/types.js';
import { VIDEO_OVERLAY_MARK } from '../../../../shared/video-overlays.js';
import { FakeObs } from '../../api/obs-fake/test-helpers.js';
import { guestFeedsOf } from '../../api/guest-feeds.js';
import { loadConfig } from '../../config.js';
import { FIRST_START_SETTING } from '../../first-start.js';
import { logBufferOf } from '../../log-view.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { announceSetupCodeIfNeeded } from '../../security/setup-code.js';
import { studioOf } from '../../studio/index.js';
import { bindObs } from '../../studio/obs.js';
import { startTestObs, type TestObs } from '../../studio/obs-test-helpers.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';
import { CAMERA, Engine, UNNAMED } from './first-start-test-helpers.js';

const OVERLAY_DIR = path.resolve(process.cwd(), '..', 'overlay');
const skip = process.env.SKIP_STUDIO_E2E === '1' || !fs.existsSync(path.join(OVERLAY_DIR, 'src', 'main.js'));
describe('Relay Pro has no first-start guide', () => {
  it('404 to an admin on every route', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-first-start-pro-'));
    vi.stubEnv('STUDIO', 'off');
    const services = await createServices(loadConfig({ DATA_DIR: dir, TLS_MODE: 'off', LOG_LEVEL: 'fatal' }));
    const app = await buildApp(services, null);
    try {
      const user = services.repos.users.create({ username: 'admin', passwordHash: 'x', role: 'admin' });
      const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
      const headers = { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
      for (const [method, url] of [['GET', ''], ['PUT', ''], ['GET', '/templates'], ['POST', '/finish']] as const) {
        const res = await app.inject({ method, url: `${FIRST_START_PATH}${url}`, headers, ...(method === 'GET' ? {} : { payload: { state: 'done' } }) });
        expect([method, url, res.statusCode]).toEqual([method, url, 404]);
      }
      expect(services.repos.settings.get(FIRST_START_SETTING, null)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      await app.close();
      await services.orchestrators.shutdown();
      closeAppDatabase(services);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('which server shows the guide by itself', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  const start = async (edition: 'pro' | 'max') => {
    services = await createServices(loadConfig({ DATA_DIR: dir, TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: edition }));
    app = await buildApp(services, null);
  };
  const stop = async () => {
    await app.close();
    await services.orchestrators.shutdown();
    closeAppDatabase(services);
  };
  const restart = async (edition: 'pro' | 'max') => {
    await stop();
    await start(edition);
  };
  const saved = () => services.repos.settings.get<unknown>(FIRST_START_SETTING, null);
  /** The one-time setup, with the code from the log. */
  const setUp = async () => {
    const warn = vi.fn();
    announceSetupCodeIfNeeded(services.repos, { warn } as unknown as AppServices['log']);
    const { setupCode } = warn.mock.calls[0]![0] as { setupCode: string };
    const send = (code: string) => app.inject({ method: 'POST', url: '/api/setup', payload: { setupCode: code, username: 'admin', password: 'correct-horse-battery' } });
    expect((await send('WRONG')).statusCode).toBe(403);
    expect(saved()).toBeNull();
    const res = await send(setupCode);
    expect(res.statusCode, res.body).toBe(200);
  };
  const signedIn = () => {
    const { record, token } = services.repos.authSessions.create(services.repos.users.list()[0]!.id, { ip: null, userAgent: null });
    return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
  };
  const guide = async () => (await app.inject({ method: 'GET', url: FIRST_START_PATH, headers: signedIn() })).json<unknown>();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-first-start-which-'));
    vi.stubEnv('STUDIO', 'off');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a new one, once it is set up, until the guide is finished; a restart changes neither', async () => {
    await start('max');
    // Started twice before anyone set it up: still a new server.
    await restart('max');
    expect(saved()).toBeNull();
    await setUp();
    expect(await guide()).toEqual({ state: 'new', show: true });
    await restart('max');
    expect(await guide()).toEqual({ state: 'new', show: true });
    await app.inject({ method: 'PUT', url: FIRST_START_PATH, headers: signedIn(), payload: { state: 'done' } });
    await restart('max');
    expect(await guide()).toEqual({ state: 'done', show: false });
  });

  it('not one that had an account before it had the guide', async () => {
    await start('max');
    services.repos.users.create({ username: 'admin', passwordHash: 'x', role: 'admin' });
    expect(saved()).toBeNull();
    await restart('max');
    expect(saved()).toEqual({ state: 'done' });
    expect(await guide()).toEqual({ state: 'done', show: false });
    await restart('max');
    expect(await guide()).toEqual({ state: 'done', show: false });
  });

  it('not one set up as Relay Pro, which writes nothing about it', async () => {
    await start('pro');
    await setUp();
    await restart('pro');
    expect(saved()).toBeNull();
    await restart('max');
    expect(await guide()).toEqual({ state: 'done', show: false });
  });
});

describe.skipIf(skip)('Relay Max: the first-start guide', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let child: TestObs;
  let fake: FakeObs;
  let engine: Engine;
  let admin: Record<string, string>;
  let operator: Record<string, string>;
  let slot: string;

  const login = (role: Role): Record<string, string> => {
    const user = services.repos.users.create({ username: role, passwordHash: 'x', role });
    const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
  };
  const get = (headers: Record<string, string>, p = '') => app.inject({ method: 'GET', url: `${FIRST_START_PATH}${p}`, headers });
  const put = (headers: Record<string, string>, payload: object) => app.inject({ method: 'PUT', url: FIRST_START_PATH, headers, payload });
  const finish = (payload: object, headers = admin) => app.inject({ method: 'POST', url: `${FIRST_START_PATH}/finish`, headers, payload: { profileId: 'default', camera: null, template: null, ...payload } });
  /** The overlay's settings, as the overlay half keeps them. */
  const settingsOf = async (name: string): Promise<unknown> => (await app.inject({ method: 'GET', url: `/studio/api/v1/overlays/${name}`, headers: admin })).json<{ settings: unknown }>().settings;
  const overlays = async (): Promise<string[]> => (await app.inject({ method: 'GET', url: '/api/system/video/overlays', headers: admin })).json<{ overlays: { name: string }[] }>().overlays.map((o) => o.name);

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-first-start-'));
    fake = new FakeObs('engine', null);
    await fake.ready();
    vi.stubEnv('STUDIO', 'on');
    vi.stubEnv('OVERLAY_DIR', OVERLAY_DIR);
    vi.stubEnv('OVERLAY_PORT', String(await freePort()));
    vi.stubEnv('SKP_STORE', 'json');
    vi.stubEnv('RELAY_PRO_OBS', '');
    const dataDir = path.join(dir, 'data');
    services = await createServices(loadConfig({ DATA_DIR: dataDir, TLS_MODE: 'off', LOG_LEVEL: 'info', RELAY_EDITION: 'max' }));
    child = await startTestObs({ dataDir, webPort: await freePort(), wsPort: fake.port, users: () => services.repos.users.list() });
    bindObs(services, child.obs);
    fake.password = child.obs.wsPassword();
    app = await buildApp(services, null);
    admin = login('admin');
    operator = login('operator');
    slot = (await guestFeedsOf(services)!.create('default', 'Stage camera')).slot;
    const studio = studioOf(services)!;
    studio.start();
    await waitFor(() => studio.status().state === 'running', 30_000, 'Overlay to run');
  }, 120_000);

  beforeEach(() => {
    services.repos.settings.set(FIRST_START_SETTING, { state: 'new' });
    engine = Engine.fresh();
    fake.respond = engine.respond;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await studioOf(services)?.stop();
    await child?.obs.stop();
    await app?.close();
    await fake?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('is shown until it is finished or skipped, to admins only, and the server remembers', async () => {
    expect((await get({})).statusCode).toBe(401);
    expect((await get(operator)).statusCode).toBe(403);
    expect((await put(operator, { state: 'skipped' })).statusCode).toBe(403);
    expect((await finish({}, operator)).statusCode).toBe(403);
    const first = await get(admin);
    expect(first.json()).toEqual({ state: 'new', show: true });
    expect(first.headers['cache-control']).toBe('no-store');
    expect((await put({ cookie: admin.cookie! }, { state: 'skipped' })).json()).toMatchObject({ code: 'csrf' });
    for (const body of [{}, { state: 'new' }, { state: 'done', more: 1 }]) expect((await put(admin, body)).statusCode).toBe(400);
    expect((await put(admin, { state: 'skipped' })).json()).toEqual({ state: 'skipped', show: false });
    expect((await get(admin)).json()).toEqual({ state: 'skipped', show: false });
    // Finished later from Settings; skipping it after that takes nothing back.
    expect((await put(admin, { state: 'done' })).json()).toEqual({ state: 'done', show: false });
    expect((await put(admin, { state: 'skipped' })).json()).toEqual({ state: 'done', show: false });
  });

  it('offers the templates of the overlay half, each with its picture on this origin; not the one for testing', async () => {
    expect((await get(operator, '/templates')).statusCode).toBe(403);
    const res = await get(admin, '/templates');
    expect(res.statusCode, res.body).toBe(200);
    const { templates } = res.json<FirstStartTemplatesResponse>();
    expect(templates.map((t) => t.name)).toEqual(expect.arrayContaining(['Alerts', 'Chat', 'Text & Clock', 'Viewer count']));
    expect(templates.map((t) => t.name)).not.toContain('Diagnostic');
    for (const t of templates) {
      expect(Object.keys(t).sort()).toEqual(['description', 'id', 'name', 'preview']);
      expect(t.preview).toMatch(/^\/studio\/api\/v1\/templates\/.+\/previews\/.+/);
    }
    const picture = await app.inject({ method: 'GET', url: templates[0]!.preview!, headers: admin });
    expect(picture.statusCode).toBe(200);
    expect(picture.headers['content-type']).toMatch(/^image\//);
  });

  it('a new engine: its camera gets the feed and the name, and one overlay from the template is on top', async () => {
    const { templates } = (await get(admin, '/templates')).json<FirstStartTemplatesResponse>();
    const clock = templates.find((t) => t.name === 'Text & Clock')!;
    const res = await finish({ camera: slot, template: clock.id, timeZone: 'America/New_York' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ state: 'done', scene: 'Camera 1', camera: 'Stage camera', overlay: 'text-clock' });
    expect(engine.items('Camera 1')).toEqual(['Stage camera', 'Overlay: text-clock']);
    expect(engine.inputs.get('Stage camera')).toEqual({ kind: CAMERA, settings: { profile: 'default', feed: `guest/${slot}`, feed_label: 'Stage camera' } });
    const { url, [VIDEO_OVERLAY_MARK]: mark } = engine.inputs.get('Overlay: text-clock')!.settings as Record<string, string>;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/o\/text-clock\?/);
    expect(mark).toMatch(/^ovl_/);
    // There is something to see on it: the time of day, not a countdown to a time nobody set.
    expect(await settingsOf('text-clock')).toEqual({ mode: 'time', timezone: 'America/New_York' });
    expect((await get(admin)).json()).toEqual({ state: 'done', show: false });

    // The overlay's key is in no answer, no log line and no audit entry.
    const key = new URL(url!).searchParams.get('key')!;
    expect(key.length).toBeGreaterThanOrEqual(16);
    const kept = `${res.body}${logBufferOf(services)!.tail(5000).join('\n')}${JSON.stringify(services.repos.audit.list({ limit: 500 }))}`;
    expect(kept).not.toContain(key);
    expect(services.repos.audit.list({ limit: 5 }).map((a) => a.action)).toEqual(expect.arrayContaining(['obs.camera', 'obs.overlay', 'first-start']));
  });

  it('asked again nothing is added twice', async () => {
    await finish({ camera: slot });
    const before = JSON.stringify([engine.scenes, [...engine.inputs]]);
    expect((await finish({ camera: slot })).json()).toMatchObject({ scene: 'Camera 1', camera: 'Stage camera' });
    expect(JSON.stringify([engine.scenes, [...engine.inputs]])).toBe(before);
  });

  it('a camera called like a scene is told apart; a hidden one is shown', async () => {
    const other = (await guestFeedsOf(services)!.create('default', 'Camera 1')).slot;
    engine.scenes[0]!.items[0]!.sceneItemEnabled = false;
    expect((await finish({ camera: other })).json()).toMatchObject({ scene: 'Camera 1', camera: 'Camera 1' });
    expect(engine.items('Camera 1')).toEqual(['Camera 1 (camera)']);
    expect(engine.scenes[0]!.items[0]!.sceneItemEnabled).toBe(true);
    await guestFeedsOf(services)!.remove('default', other);
  });

  it('no camera without a feed: it is added to the scene on air, behind what is there, as large as the picture', async () => {
    engine.inputs.set(UNNAMED, { kind: CAMERA, settings: { profile: 'default', feed: 'guest/aaaaaaaaaa' } });
    engine.inputs.set('Logo', { kind: 'image_source', settings: {} });
    engine.scene('Break', ['Logo']);
    engine.program = 'Break';
    expect((await finish({ camera: slot })).json()).toMatchObject({ scene: 'Break' });
    expect(engine.items('Break')).toEqual(['Stage camera', 'Logo']);
    expect(engine.items('Camera 1')).toEqual([UNNAMED]);
    expect(engine.inputs.get(UNNAMED)!.settings.feed).toBe('guest/aaaaaaaaaa');
    expect(engine.scenes[1]!.items[0]!.transform).toMatchObject({ boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsWidth: 1280, boundsHeight: 720 });
  });

  it('nothing chosen: finished, and the engine is not asked', async () => {
    const before = fake.requests.length;
    expect((await finish({})).json()).toEqual({ state: 'done', scene: null, camera: null, overlay: null });
    expect(fake.requests.length).toBe(before);
  });

  it('what is not there, and what is not a feed or a template: refused in words, the guide not finished', async () => {
    expect((await finish({ camera: 'zzzzzzzzzz' })).json()).toEqual({ error: 'There is no such camera. It may have been removed.', code: 'unknown_guest_feed' });
    expect((await finish({ template: 'com.example.none' })).json()).toEqual({ error: 'There is no such template. It may have been removed.', code: 'template_not_found' });
    expect((await finish({ profileId: 'nobody' })).statusCode).toBe(404);
    for (const body of [{ camera: '../x' }, { template: '../../etc' }, { url: 'http://192.0.2.7/' }]) expect((await finish(body)).statusCode).toBe(400);
    expect((await get(admin)).json()).toEqual({ state: 'new', show: true });
  });

  it('it fails after the overlay was made: said in words, and the next try uses that overlay', async () => {
    const before = await overlays();
    engine.refuse.add('CreateInput');
    const failed = await finish({ camera: slot, template: 'com.dprtmnt.chat' });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toEqual({ error: 'Video could not set up the first scene. Try again in a moment.', code: 'obs_refused' });
    expect((await get(admin)).json()).toMatchObject({ show: true });
    engine.refuse.clear();
    expect((await finish({ camera: slot, template: 'com.dprtmnt.chat' })).json()).toMatchObject({ overlay: 'chat' });
    expect((await overlays()).filter((o) => !before.includes(o))).toEqual(['chat']);
    // Gone through again another day it makes another one.
    expect((await finish({ template: 'com.dprtmnt.chat' })).json()).toMatchObject({ overlay: 'chat-2' });
  });

  it("a browser that doesn't say its time zone, or says one there isn't: the clock shows this server's time; another template keeps its own settings", async () => {
    expect((await finish({ template: 'com.ctd.text-clock' })).json()).toMatchObject({ overlay: 'text-clock-2' });
    expect(await settingsOf('text-clock-2')).toEqual({ mode: 'time' });
    expect((await finish({ template: 'com.ctd.text-clock', timeZone: 'Mars/Olympus' })).json()).toMatchObject({ overlay: 'text-clock-3' });
    expect(await settingsOf('text-clock-3')).toEqual({ mode: 'time' });
    expect((await finish({ template: 'dev.skp.viewers', timeZone: 'America/New_York' })).json()).toMatchObject({ overlay: 'viewers' });
    expect(await settingsOf('viewers')).toEqual({});
    for (const timeZone of [5, null, 'A'.repeat(65)]) expect((await finish({ timeZone })).statusCode).toBe(400);
  });

  it('video is not running: said so, and the guide is not finished', async () => {
    await child.crash();
    const res = await finish({ camera: slot });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'Video is not running.', code: 'obs_unavailable' });
    expect((await get(admin)).json()).toMatchObject({ show: true });
  });
});
