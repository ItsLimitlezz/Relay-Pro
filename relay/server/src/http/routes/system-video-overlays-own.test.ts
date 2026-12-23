// Relay Max: overlays put into an engine that has an Overlay source of its own (docs/relay-pro/OBS.md
// → The engine's own Overlay source), and what is left of engines from before it. The same routes and
// the same pretend engine as system-video-overlays.test.ts, with the kind listed; the Studio is a small
// stand-in for its API, so this file needs no Overlay beside Relay.
// - a new source is of that kind and is given the overlay's id: no address, no key, no size;
// - it is found again by its kind and id, and a browser source Relay made before is used, not doubled;
// - the repair never touches such a source;
// - an engine without the kind gets browser sources, and an Overlay source left in it doesn't count;
// - a new one is fitted into the engine's picture, whatever its size, before anyone sees it.

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import { OVERLAY_SOURCE_KIND, VIDEO_OVERLAY_MARK, VIDEO_OVERLAYS_PATH, type VideoOverlaysResponse } from '../../../../shared/video-overlays.js';
import { FakeObs } from '../../api/obs-fake/test-helpers.js';
import { loadConfig } from '../../config.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { IDENTITY_HEADER } from '../../studio/identity.js';
import { describeSource } from '../../studio/desk-names.js';
import { bindStudio, type Studio } from '../../studio/index.js';
import { bindObs } from '../../studio/obs.js';
import { startTestObs, type TestObs } from '../../studio/obs-test-helpers.js';
import { freePort } from '../../studio/test-helpers.js';
import { Engine } from '../../studio/video-overlays-test-helpers.js';
import { overlayPlace, readStudioOverlay, repairOverlaySources, studioCallerForRelay } from '../../studio/video-overlays.js';
import { buildApp } from '../app.js';

const ID = 'ovl_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const NAME = 'lower-third';
const KEY = 'the-key-of-the-lower-third';
const SOURCE = NAME;

describe('where a new overlay goes in the picture', () => {
  const whole = { width: 1920, height: 1080 };
  it.each([
    ['the picture overlays are drawn for: as the engine puts it', whole, [1920, 1080], null],
    ['a smaller picture: all of it is seen', whole, [1280, 720], [0, 0, 0.667]],
    ['a larger one: it is filled', whole, [3840, 2160], [0, 0, 2]],
    ['a chat column keeps its share of the picture', { width: 560, height: 1000 }, [1280, 720], [0, 0, 0.667]],
    ['one drawn in 4K is not cut off', { width: 3840, height: 2160 }, [1920, 1080], [0, 0, 0.5]],
    ['a picture of another shape: in the middle, as a camera is', whole, [1080, 1920], [0, 656.25, 0.563]],
    ['one that is only tall is seen whole', { width: 1080, height: 1920 }, [1920, 1080], [420, 0, 0.563]],
    ['no size named: taken for a whole picture', { width: null, height: null }, [1280, 720], [0, 0, 0.667]],
  ] as const)('%s', (_, overlay, [width, height], want) => {
    const place = overlayPlace(overlay, { width, height });
    expect(place && [place.positionX, place.positionY, Math.round(place.scaleX * 1000) / 1000]).toEqual(want);
    if (place) expect(place.scaleY).toBe(place.scaleX);
  });
});

describe('Relay Max: an engine with an Overlay source of its own', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let half: http.Server;
  let port: number;
  let child: TestObs;
  let fake: FakeObs;
  let engine: Engine;
  let headers: Record<string, string>;
  let studio: Studio;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-video-overlays-own-'));
    // The Studio's API, as much of it as Relay reads.
    half = http.createServer((req, res) => {
      const p = (req.url ?? '').split('?')[0];
      const item = { id: ID, slug: NAME, rev: 3, status: 'ok', template: { id: 'com.example.lower', version: '1.0.0' } };
      const body =
        p === '/api/v1/overlays'
          ? { items: [item] }
          : p === `/api/v1/overlays/${ID}`
            ? item
            : p === `/api/v1/overlays/${ID}/url`
              ? { urls: [{ canvas: 'tall', width: 1080, height: 1920, url: `https://overlay.example.com/o/${NAME}?key=${KEY}&canvas=tall` }, { canvas: 'main', width: 1920, height: 1080, url: `https://overlay.example.com/o/${NAME}?key=${KEY}` }] }
              : null;
      res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body ?? {}));
    });
    await new Promise<void>((r) => half.listen(0, '127.0.0.1', r));
    port = (half.address() as AddressInfo).port;
    fake = new FakeObs('engine', null);
    await fake.ready();
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', '');
    const dataDir = path.join(dir, 'data');
    services = await createServices(loadConfig({ DATA_DIR: dataDir, TLS_MODE: 'off', LOG_LEVEL: 'fatal', RELAY_EDITION: 'max' }));
    const signed = () => ({ [IDENTITY_HEADER]: 'signed' });
    studio = { config: { enabled: true, port }, identity: { headersFor: signed, headersForToken: signed }, status: () => ({ state: 'running', pid: 1, restarts: 0 }) } as unknown as Studio;
    bindStudio(services, studio);
    child = await startTestObs({ dataDir, webPort: await freePort(), wsPort: fake.port, users: () => services.repos.users.list() });
    bindObs(services, child.obs);
    fake.password = child.obs.wsPassword();
    app = await buildApp(services, null);
    await app.ready();
    const user = services.repos.users.create({ username: 'alex', passwordHash: 'x', role: 'operator' });
    const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    headers = { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await child?.obs.stop();
    await app?.close();
    await fake?.close();
    await new Promise((r) => half.close(r));
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  beforeEach(() => {
    engine = new Engine();
    engine.kinds.push(OVERLAY_SOURCE_KIND);
    engine.inputs.set('Camera', { kind: 'v4l2_input', settings: {} });
    engine.scene('Live', ['Camera']);
    engine.scene('Break');
    engine.program = 'Live';
    fake.respond = engine.respond;
    fake.frames.length = 0;
  });

  const act = (what: 'add' | 'show' | 'hide', payload: object = {}) => app.inject({ method: 'POST', url: `${VIDEO_OVERLAYS_PATH}/${ID}/${what}`, headers, payload });
  const state = async () => (await app.inject({ method: 'GET', url: VIDEO_OVERLAYS_PATH, headers })).json<VideoOverlaysResponse>().overlays[0]!.onProgram;
  const sent = (type: string) =>
    fake.frames
      .map((f) => JSON.parse(f) as { d: { requestType?: string; requestData?: Record<string, unknown> } })
      .filter((f) => f.d.requestType === type)
      .map((f) => f.d.requestData);
  const put = (scene: string, name: string, kind: string, settings: Record<string, unknown>) => {
    engine.inputs.set(name, { kind, settings });
    engine.named(scene).items.push({ sceneItemId: 500 + engine.inputs.size, sourceName: name });
  };
  const names = (scene: string) => engine.named(scene).items.map((i) => [i.sourceName, i.sceneItemEnabled !== false]);

  it('made: the engine is given the overlay\'s id, on top, and nothing else: no address, no key, no size', async () => {
    const res = await act('add');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ result: 'added', scene: 'Live', source: SOURCE });
    expect(engine.inputs.get(SOURCE)).toEqual({ kind: 'ctd_overlay_source', settings: { overlay_id: ID } });
    expect(names('Live')).toEqual([['Camera', true], [SOURCE, true]]);
    const all = fake.frames.join('\n');
    expect(all).not.toContain(KEY);
    expect(all).not.toMatch(/\/o\/|http/);
    expect((await act('add')).json()).toEqual({ result: 'already', scene: 'Live', source: SOURCE });
    // Another scene gets the same source.
    expect((await act('add', { scene: 'Break' })).json()).toEqual({ result: 'added', scene: 'Break', source: SOURCE });
    expect(sent('CreateInput')).toHaveLength(1);
  });

  it('a picture of 1280x720 (a server without a graphics card): fitted into it, and only then seen', async () => {
    engine.picture = { width: 1280, height: 720 };
    const fitted = { positionX: 0, positionY: 0, scaleX: expect.closeTo(2 / 3, 10) as number, scaleY: expect.closeTo(2 / 3, 10) as number };
    expect((await act('show')).json()).toEqual({ result: 'added', scene: 'Live', source: SOURCE });
    expect(engine.named('Live').items.at(-1)).toMatchObject({ sourceName: SOURCE, sceneItemEnabled: true, transform: fitted });
    const changes = fake.frames.map((f) => (JSON.parse(f) as { d: { requestType?: string } }).d.requestType ?? '').filter((t) => /^(Create|Set)/.test(t));
    expect(changes).toEqual(['CreateInput', 'SetSceneItemTransform', 'SetSceneItemIndex', 'SetSceneItemEnabled']);
    expect(sent('CreateInput')[0]).toMatchObject({ sceneItemEnabled: false });
    // The same source in another scene is fitted there too.
    expect((await act('add', { scene: 'Break' })).json()).toMatchObject({ result: 'added', source: SOURCE });
    expect(engine.named('Break').items[0]).toMatchObject({ sourceName: SOURCE, sceneItemEnabled: true, transform: fitted });
    // An engine that won't have it: the overlay is in the scene and seen all the same.
    engine.scene('Later');
    fake.respond = (type, d) => (type === 'SetSceneItemTransform' ? { code: 703 } : engine.respond(type, d));
    expect((await act('add', { scene: 'Later' })).json()).toMatchObject({ result: 'added' });
    expect(names('Later')).toEqual([[SOURCE, true]]);
  });

  it('a picture of 1920x1080, which overlays are drawn for: left as the engine puts it, seen at once', async () => {
    await act('show');
    expect(sent('CreateInput')[0]).toMatchObject({ sceneItemEnabled: true });
    expect([...sent('SetSceneItemTransform'), ...sent('SetSceneItemEnabled')]).toEqual([]);
  });

  it('on air and off: found again by its kind and id, whatever it is called and whoever made it', async () => {
    expect(await state()).toBe('absent');
    expect((await act('show')).json()).toEqual({ result: 'added', scene: 'Live', source: SOURCE });
    expect(await state()).toBe('on-air');
    expect((await act('hide')).json()).toEqual({ result: 'hidden', scene: 'Live', source: SOURCE });
    expect(await state()).toBe('hidden');
    expect((await act('show')).json()).toEqual({ result: 'shown', scene: 'Live', source: SOURCE });

    engine.program = 'Break';
    put('Break', 'Names of guests', OVERLAY_SOURCE_KIND, { overlay_id: ID, overlay_name: 'an old name', canvas: 'tall' });
    expect(await state()).toBe('on-air');
    expect((await act('show')).json()).toEqual({ result: 'already', scene: 'Break', source: 'Names of guests' });
    expect((await act('hide')).json()).toEqual({ result: 'hidden', scene: 'Break', source: 'Names of guests' });
    // Its settings are never written: not its label, not its canvas.
    expect(sent('SetInputSettings')).toEqual([]);
  });

  it('another overlay\'s source, and one set to no overlay yet, are not this overlay', async () => {
    put('Live', 'Clock', OVERLAY_SOURCE_KIND, { overlay_id: 'ovl_other' });
    put('Live', 'Empty', OVERLAY_SOURCE_KIND, {});
    expect(await state()).toBe('absent');
    expect((await act('hide')).json()).toMatchObject({ result: 'already', source: null });
    expect((await act('show')).json()).toMatchObject({ result: 'added', source: SOURCE });
  });

  it('one set to the tall canvas in another scene is not taken for this one', async () => {
    put('Break', 'Tall', OVERLAY_SOURCE_KIND, { overlay_id: ID, canvas: 'tall' });
    expect((await act('show')).json()).toMatchObject({ result: 'added', source: SOURCE });
    expect(engine.inputs.get(SOURCE)).toEqual({ kind: OVERLAY_SOURCE_KIND, settings: { overlay_id: ID } });
  });

  it('a browser source Relay made before the engine had the kind is still this overlay: used and repaired, not swapped, not doubled', async () => {
    const url = (key: string) => `http://127.0.0.1:${port}/o/${NAME}?key=${key}`;
    put('Break', SOURCE, 'browser_source', { url: url('an-old-key'), width: 1920, height: 1080, [VIDEO_OVERLAY_MARK]: ID });
    put('Break', 'Own', OVERLAY_SOURCE_KIND, { overlay_id: 'ovl_other' });
    const caller = studioCallerForRelay(studio);
    expect(await repairOverlaySources(child.obs, port, (id) => readStudioOverlay(studio, caller, id))).toBe(1);
    // The repair wrote to the browser source and to nothing else.
    expect(sent('SetInputSettings')).toEqual([{ inputName: SOURCE, inputSettings: { url: url(KEY) }, overlay: true }]);
    expect(engine.inputs.get('Own')!.settings).toEqual({ overlay_id: 'ovl_other' });

    expect((await act('show')).json()).toEqual({ result: 'added', scene: 'Live', source: SOURCE });
    expect(await state()).toBe('on-air');
    expect((await act('hide')).json()).toMatchObject({ result: 'hidden' });
    expect(sent('CreateInput')).toEqual([]);
    expect(engine.inputs.get(SOURCE)!.kind).toBe('browser_source');
  });

  describe('a person put it there by hand, from its public address', () => {
    /** Between the camera and a frame, as somebody placed it. */
    const placed = { positionX: 1200, positionY: 40, rotation: 0, scaleX: 0.35, scaleY: 0.35, cropLeft: 12 };
    const byHand = (settings: Record<string, unknown>, more: Record<string, unknown> = {}) => {
      put('Live', 'My names', 'browser_source', { url: `https://relay.example.com/o/${NAME}?key=${KEY}`, ...settings });
      Object.assign(engine.named('Live').items.at(-1)!, { transform: placed, sceneItemLocked: true, ...more });
      put('Live', 'Frame', 'image_source', {});
    };
    const own = () => engine.named('Live').items.find((i) => i.sourceName === SOURCE)!;

    it('Show puts the engine\'s own where that one is: as large, right above it, locked as it is; seen only once it is there', async () => {
      byHand({ width: 1920, height: 1080 });
      expect(await state()).toBe('not-drawing');
      expect((await act('show')).json()).toEqual({ result: 'added', scene: 'Live', source: SOURCE });
      expect(names('Live')).toEqual([['Camera', true], ['My names', false], [SOURCE, true], ['Frame', true]]);
      expect(own()).toMatchObject({ transform: placed, sceneItemLocked: true });
      const changes = fake.frames.map((f) => (JSON.parse(f) as { d: { requestType?: string } }).d.requestType ?? '').filter((t) => /^(Create|Set)/.test(t));
      expect(changes).toEqual(['CreateInput', 'SetSceneItemTransform', 'SetSceneItemIndex', 'SetSceneItemLocked', 'SetSceneItemEnabled', 'SetSceneItemEnabled']);
      expect(sent('CreateInput')[0]).toMatchObject({ sceneItemEnabled: false });
      // The person's own is hidden, and is as they made it.
      expect(engine.inputs.get('My names')!.settings).toEqual({ url: `https://relay.example.com/o/${NAME}?key=${KEY}`, width: 1920, height: 1080 });
      expect(await state()).toBe('on-air');
    });

    it('taken off air first, then shown: there too', async () => {
      byHand({ width: 1920, height: 1080 }, { sceneItemLocked: false });
      expect((await act('hide')).json()).toEqual({ result: 'hidden', scene: 'Live', source: 'My names' });
      await act('show');
      expect(names('Live')).toEqual([['Camera', true], ['My names', false], [SOURCE, true], ['Frame', true]]);
      expect(own().transform).toMatchObject(placed);
      expect(own().sceneItemLocked).toBeUndefined();
    });

    it('fitted into bounds: into the same ones', async () => {
      const bounds = { boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0, boundsWidth: 640, boundsHeight: 360 };
      byHand({ width: 1920, height: 1080 }, { transform: { ...placed, ...bounds } });
      await act('show');
      expect(own().transform).toMatchObject({ ...placed, ...bounds });
    });

    it('a page of another size, or of a size nobody set, shows another part of the overlay: Relay\'s own goes to its usual place, on top', async () => {
      engine.picture = { width: 1280, height: 720 };
      for (const settings of [{ width: 1280, height: 720 }, {}]) {
        engine.named('Live').items.length = 1;
        engine.inputs.delete(SOURCE);
        byHand(settings);
        await act('show');
        expect(names('Live')).toEqual([['Camera', true], ['My names', false], ['Frame', true], [SOURCE, true]]);
        expect(own().transform).toEqual({ positionX: 0, positionY: 0, scaleX: expect.closeTo(2 / 3, 10) as number, scaleY: expect.closeTo(2 / 3, 10) as number });
        expect(own().sceneItemLocked).toBeUndefined();
      }
    });
  });

  it('several people at once: it is there once', async () => {
    const res = await Promise.all([act('show'), act('add'), act('show')]);
    expect(res.map((r) => r.json().result).sort()).toEqual(['added', 'already', 'already']);
    expect(sent('CreateInput')).toHaveLength(1);
  });

  it('an engine without the kind: a browser source as ever; an Overlay source left in it draws nothing and doesn\'t count', async () => {
    engine.kinds = engine.kinds.filter((k) => k !== OVERLAY_SOURCE_KIND);
    put('Live', 'From the newer one', OVERLAY_SOURCE_KIND, { overlay_id: ID });
    expect(await state()).toBe('not-drawing');
    expect((await act('show')).json()).toEqual({ result: 'added', scene: 'Live', source: SOURCE });
    expect(engine.inputs.get(SOURCE)).toEqual({ kind: 'browser_source', settings: { url: `http://127.0.0.1:${port}/o/${NAME}?key=${KEY}`, width: 1920, height: 1080, [VIDEO_OVERLAY_MARK]: ID } });
    expect(names('Live')).toEqual([['Camera', true], ['From the newer one', false], [SOURCE, true]]);
    expect(await state()).toBe('on-air');
    // One so old that it doesn't know the question either.
    const answer = engine.respond;
    fake.respond = (type, d) => (type === 'GetInputKindList' ? { code: 204 } : answer(type, d));
    expect((await act('show')).json()).toMatchObject({ result: 'already', source: SOURCE });
  });

  it('on the Studio\'s page it is an overlay by its own name: neither the engine\'s kind nor a prefix is read', () => {
    const said = (name: string) => describeSource({ name, kind: OVERLAY_SOURCE_KIND, settings: {} }, () => null);
    expect(said(SOURCE)).toEqual({ name: NAME, kind: 'overlay', type: 'Overlay', slot: null });
    expect(said('ctd_overlay_source 2').name).toBe('Overlay');
  });
});
