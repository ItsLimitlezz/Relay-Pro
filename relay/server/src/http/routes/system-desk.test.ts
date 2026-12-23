// Relay Max: the Studio's scenes, sources, transitions and sound (/api/system/desk, shared/desk.ts).
// Relay as main() builds it, with the engine's obs-websocket played by FakeObs with a small engine
// behind it (studio/desk-test-helpers.ts), on the port Relay's own service for the engine says.
// What is proved here:
// - what a person reads: plain names, the order of the engine's own lists, whether a camera is
//   online; never an address, a file's path, a key or the engine's names;
// - every change does what it says in the engine, answers with the state after it, and is on the
//   audit trail by names only; what is refused is refused in plain words and changes nothing;
// - Preview is Relay's own, the two screens change places after a take, and the engine's own
//   two-screen mode is used, not switched, where it is on;
// - what someone else changes is seen at the next read, and nothing is asked twice while nothing did;
// - nobody signed in, no CSRF token, a role OBS is not for, Relay Pro: refused.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../../shared/api.js';
import { DESK_PATH, type DeskState } from '../../../../shared/desk.js';
import type { Role } from '../../../../shared/types.js';
import { VIDEO_OVERLAY_MARK } from '../../../../shared/video-overlays.js';
import { guestFeedsOf } from '../../api/guest-feeds.js';
import { FakeObs } from '../../api/obs-fake/test-helpers.js';
import { loadConfig } from '../../config.js';
import { logBufferOf } from '../../log-view.js';
import { closeAppDatabase, createServices } from '../../main.js';
import type { AppServices } from '../../services.js';
import { FakeEngine, FAKE_JPEG } from '../../studio/desk-test-helpers.js';
import { bindObs } from '../../studio/obs.js';
import { startTestObs, type TestObs } from '../../studio/obs-test-helpers.js';
import { freePort, waitFor } from '../../studio/test-helpers.js';
import { buildApp } from '../app.js';

const KEY = 'a-key-nobody-may-read-0001';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('Relay Max: the Studio works the scenes, the sources and the sound', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let child: TestObs;
  let fake: FakeObs;
  let engine: FakeEngine;
  let slot: string;
  let admin: Record<string, string>;
  let operator: Record<string, string>;
  let n = 0;

  function login(role: Role) {
    const user = services.repos.users.create({ username: `${role}-${n++}`, passwordHash: 'x', role });
    const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    return { user, headers: { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken } };
  }
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', p: string, payload?: unknown, headers = operator) =>
    app.inject({ method, url: `${DESK_PATH}${p}`, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  const state = async (): Promise<DeskState> => {
    const res = await call('GET', '');
    expect(res.statusCode, res.body).toBe(200);
    return res.json<DeskState>();
  };
  const idOf = (name: string): string => engine.scene(name).id;
  const lastAudit = () => services.repos.audit.list({ limit: 1 })[0];
  async function asset(name: string, kind: 'image' | 'video' | 'audio' | 'lut', data: Buffer, profileId: string | null = null): Promise<string> {
    const sha = crypto.createHash('sha256').update(data).digest('hex');
    if (!services.blobStore.has(sha)) await services.blobStore.write(sha, (async function* () { yield data; })(), { kind: kind === 'lut' ? 'other' : kind });
    return services.repos.assetLibrary.create({ sha256: sha, name, kind, profileId, uploadedBy: null }).id;
  }
  /** What the media server says arrives: the camera is online, or it isn't. */
  const cameraOnline = (online: boolean): void => {
    const path = `guest/${slot}`;
    guestFeedsOf(services)!.apply(new Map(online ? [[path, { name: path, ready: true, online: true, available: true, readyTime: new Date().toISOString(), tracks: ['H264'], bytesReceived: 1000, source: { type: 'rtmpConn', id: 'x' } } as never]] : []), Date.now());
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-desk-'));
    fake = new FakeObs('engine', null);
    await fake.ready();
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', '');
    const dataDir = path.join(dir, 'data');
    services = await createServices(loadConfig({ DATA_DIR: dataDir, TLS_MODE: 'off', LOG_LEVEL: 'info', RELAY_EDITION: 'max' }));
    child = await startTestObs({ dataDir, webPort: await freePort(), wsPort: fake.port, users: () => services.repos.users.list() });
    bindObs(services, child.obs);
    fake.password = child.obs.wsPassword();
    app = await buildApp(services, null);
    await app.ready();
    slot = (await guestFeedsOf(services)!.create('default', 'Stage camera')).slot;
    admin = login('admin').headers;
    operator = login('operator').headers;
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    await child?.obs.stop();
    await fake?.close();
    await services?.orchestrators.shutdown();
    if (services) closeAppDatabase(services);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  beforeEach(async () => {
    engine = new FakeEngine(fake);
    const wide = engine.addScene('Wide');
    engine.addScene('Interview');
    engine.addScene('Break');
    const camera = engine.addInput('Stage camera (Relay)', 'ctd_relay_feed_source', { feed: `guest/${slot}`, feed_label: 'An older name', profile: 'default' });
    const overlay = engine.addInput('Overlay: lower-third', 'browser_source', { url: `http://127.0.0.1:4850/o/lower-third?key=${KEY}`, [VIDEO_OVERLAY_MARK]: 'ovl_1' });
    engine.put(wide, camera);
    engine.put(wide, overlay);
    engine.say('SceneListChanged'); // the connection of the test before is still open: another engine, as after a restart
    await new Promise((r) => setTimeout(r, 20)); // and it has heard that
  });

  it('the state: the lists in the engine\'s own order, plain names, the camera\'s state; no address, no path, no engine name', async () => {
    await new Promise((r) => setTimeout(r, 20));
    engine.addInput('Song.mp3', 'ffmpeg_source', { local_file: '/data/blobs/ab/song' });
    engine.put(engine.scene('Wide'), engine.addInput('CTD Relay Feed Source', 'ctd_relay_feed_source'));
    engine.put(engine.scene('Wide'), engine.addInput('Site', 'browser_source', { url: `https://www.example.com/?token=${KEY}` }));
    engine.say('InputCreated');
    await new Promise((r) => setTimeout(r, 20));
    const res = await call('GET', '');
    expect(res.headers['cache-control']).toBe('no-store');
    const s = res.json<DeskState>();
    expect(s.scenes.map((x) => x.name)).toEqual(['Wide', 'Interview', 'Break']);
    expect(s.program).toBe(idOf('Wide'));
    expect(s.preview).toBe(idOf('Wide')); // nothing chosen yet: what is on air
    expect(s.items.map(({ id: _, ...i }) => i)).toEqual([
      { name: 'Site', kind: 'other', type: 'Web page', shown: true },
      { name: 'Camera', kind: 'camera', type: 'Camera', shown: true, online: null },
      { name: 'lower-third', kind: 'overlay', type: 'Overlay', shown: true },
      { name: 'Stage camera', kind: 'camera', type: 'Camera', shown: true, online: false },
    ]);
    expect(s.transitions).toEqual([{ name: 'Fade', kind: 'fade' }, { name: 'Cut', kind: 'cut' }]);
    // Those that can be heard now first; an overlay whose sound the engine does not get is not there.
    expect(s.sound.map((x) => [x.name, x.onAir])).toEqual([['Stage camera', true], ['Camera', true], ['Song.mp3', false]]);
    expect(s.changesWait).toBe(false);
    expect(res.body).not.toContain(KEY);
    expect(res.body).not.toMatch(/http|127\.0\.0\.1|\/data|key=|ctd|obs|_source|\(Relay\)/i);

    cameraOnline(true);
    expect((await state()).items.at(-1)).toMatchObject({ name: 'Stage camera', online: true });
    cameraOnline(false);
  });

  it('nothing changed: the engine is not asked for everything again; something changed there: seen at the next read', async () => {
    await state();
    await new Promise((r) => setTimeout(r, 20));
    await state();
    const before = fake.requests.filter((r) => r === 'GetInputList').length;
    await state();
    await state();
    expect(fake.requests.filter((r) => r === 'GetInputList').length).toBe(before);
    expect(fake.open()).toHaveLength(1); // one connection, however often it is asked
    engine.scene('Break').name = 'Pause';
    engine.say('SceneNameChanged');
    await vi.waitFor(async () => expect((await state()).scenes.map((x) => x.name)).toEqual(['Wide', 'Interview', 'Pause']));
  });

  it('scenes: added on Preview, renamed, moved, removed; a taken name, the one on Program and the only one are refused', async () => {
    const made = await call('POST', '/scenes', { name: '  Second   camera ' });
    expect(made.statusCode, made.body).toBe(200);
    const id = made.json<{ id: string }>().id;
    expect(made.json<{ state: DeskState }>().state).toMatchObject({ preview: id, program: idOf('Wide'), items: [] });
    expect(engine.scenes.map((s) => s.name)).toContain('Second camera');
    expect(lastAudit()).toMatchObject({ action: 'obs.scene', detail: 'scene "Second camera" added' });

    const changed = await call('PATCH', `/scenes/${id}`, { name: 'Close-up', to: 1 });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json<DeskState>().scenes.map((s) => s.name)).toEqual(['Wide', 'Close-up', 'Interview', 'Break']);

    for (const [method, p, body] of [['POST', '/scenes', { name: 'Wide' }], ['PATCH', `/scenes/${id}`, { name: 'Overlay: lower-third' }]] as const) {
      const res = await call(method, p, body);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'That name is taken already. Choose another one.', code: 'name_taken' });
    }
    const onAir = await call('DELETE', `/scenes/${idOf('Wide')}`);
    expect(onAir.statusCode).toBe(409);
    expect(onAir.json()).toEqual({ error: '"Wide" is on Program. Put another scene on Program first.', code: 'scene_on_program' });

    const removed = await call('DELETE', `/scenes/${id}`);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json<DeskState>().preview).toBe(idOf('Wide')); // the one on Preview is gone: back to what is on air
    expect((await call('DELETE', `/scenes/${id}`)).json()).toMatchObject({ code: 'scene_not_found' });
    engine.scenes = [engine.scene('Wide')];
    engine.say('SceneListChanged');
    await vi.waitFor(async () => expect((await state()).scenes).toHaveLength(1));
    engine.program = '';
    engine.say('SceneListChanged');
    await vi.waitFor(async () => expect((await state()).program).toBeNull());
    expect((await call('DELETE', `/scenes/${idOf('Wide')}`)).json()).toMatchObject({ code: 'last_scene' });
  });

  it('an engine that can\'t put scenes in order says so in words', async () => {
    engine.plugin = false;
    const res = await call('PATCH', `/scenes/${idOf('Break')}`, { to: 0 });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "This version of video can't put scenes in another order.", code: 'obs_refused' });
  });

  it('Preview is Relay\'s own; a take puts that scene on Program with the transition named, and the screens change places', async () => {
    const seen = await call('POST', '/preview', { scene: idOf('Interview') });
    expect(seen.json<DeskState>()).toMatchObject({ preview: idOf('Interview'), program: idOf('Wide'), items: [] });
    expect(engine.preview).toBeNull(); // the engine's own mode was not switched on
    expect((await state()).preview).toBe(idOf('Interview')); // the same for everyone

    const taken = await call('POST', '/take', { scene: idOf('Interview'), transition: 'Cut' });
    expect(taken.statusCode, taken.body).toBe(200);
    expect(taken.json<DeskState>()).toMatchObject({ program: idOf('Interview'), preview: idOf('Wide') });
    expect([engine.program, engine.transition]).toEqual([idOf('Interview'), 'Cut']);
    expect(lastAudit()).toMatchObject({ action: 'obs.take', detail: 'scene "Interview" to Program (Cut)' });

    const none = await call('POST', '/take', { scene: idOf('Wide'), transition: 'Swirl' });
    expect(none.statusCode).toBe(404);
    expect(engine.program).toBe(idOf('Interview'));
  });

  it('the engine\'s own two-screen mode, switched on in OBS: its Preview is used, and it is said that changes wait', async () => {
    engine.preview = idOf('Break');
    engine.say('StudioModeStateChanged');
    await vi.waitFor(async () => expect(await state()).toMatchObject({ preview: idOf('Break'), changesWait: true }));
    await call('POST', '/preview', { scene: idOf('Interview') });
    expect(engine.preview).toBe(idOf('Interview'));
    expect((await call('POST', '/take', { scene: idOf('Interview'), transition: 'Fade' })).statusCode).toBe(200);
    expect(engine.program).toBe(idOf('Interview'));
  });

  it('a camera: named as the person named it, over the whole picture, behind the overlays, shown last; the same source in a second scene', async () => {
    const frames = fake.frames.length;
    engine.inputs = engine.inputs.filter((i) => i.kind !== 'ctd_relay_feed_source');
    engine.scene('Wide').items.shift();
    engine.addInput('Logo', 'image_source');
    engine.scene('Wide').items.unshift({ sceneItemId: 900, source: engine.input('Logo')!.id, enabled: true, transform: {} });
    engine.say('InputRemoved');
    await new Promise((r) => setTimeout(r, 20));
    const res = await call('POST', `/scenes/${idOf('Wide')}/items`, { kind: 'camera', slot });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ result: 'added', name: 'Stage camera' });
    expect(engine.input('Stage camera')).toMatchObject({ kind: 'ctd_relay_feed_source', settings: { feed: `guest/${slot}`, feed_label: 'Stage camera', profile: 'default' } });
    expect(engine.inScene('Wide')).toEqual(['Logo', 'Stage camera', 'Overlay: lower-third']);
    expect(engine.scene('Wide').items[1]).toMatchObject({ enabled: true, transform: { boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsWidth: 1280, boundsHeight: 720 } });
    // On air it was never seen out of its place: made hidden, placed, then shown.
    const sent = fake.frames.slice(frames).map((f) => JSON.parse(f) as { d: { requestType: string; requestData?: Record<string, unknown> } });
    expect(sent.find((f) => f.d.requestType === 'CreateInput')?.d.requestData?.sceneItemEnabled).toBe(false);
    expect(lastAudit()).toMatchObject({ action: 'obs.source', detail: '"Stage camera" added to scene "Wide"' });

    const again = await call('POST', `/scenes/${idOf('Wide')}/items`, { kind: 'camera', slot });
    expect(again.json()).toMatchObject({ result: 'already' });
    const inputs = engine.inputs.length;
    await call('POST', `/scenes/${idOf('Break')}/items`, { kind: 'camera', slot });
    expect(engine.inputs).toHaveLength(inputs);
    expect(engine.inScene('Break')).toEqual(['Stage camera']);
    expect((await call('POST', `/scenes/${idOf('Break')}/items`, { kind: 'camera', slot: 'zzzzzzzzzz' })).json()).toMatchObject({ code: 'camera_not_found' });
  });

  it('the same camera added by several people at once is there once', async () => {
    const all = await Promise.all([admin, operator, operator].map((headers) => call('POST', `/scenes/${idOf('Interview')}/items`, { kind: 'camera', slot }, headers)));
    expect(all.map((r) => r.json<{ result: string }>().result).sort()).toEqual(['added', 'already', 'already']);
    expect(engine.inScene('Interview')).toEqual(['Stage camera (Relay)']);
  });

  it('media from the Library: a picture, a moving picture, music; what is not theirs or not media is not found; no path in the answer', async () => {
    const logo = await asset('OBS logo', 'image', PNG);
    const gif = await asset('Wave', 'image', Buffer.from('GIF89a-not-really'));
    const song = await asset('Song', 'audio', Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64)]));
    const clip = await asset('Clip', 'video', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64)]));
    const lut = await asset('Warm', 'lut', Buffer.from('TITLE "warm"'));
    const listed = (await call('GET', '/sources')).json<{ cameras: unknown; media: { name: string; type: string }[] }>();
    expect(listed.cameras).toEqual([{ slot, name: 'Stage camera', online: false }]);
    expect(listed.media.map((m) => [m.name, m.type]).sort()).toEqual([['Clip', 'video'], ['OBS logo', 'image'], ['Song', 'audio'], ['Wave', 'image']]);

    for (const [id, body] of [[logo, {}], [gif, {}], [song, {}], [clip, { repeat: true }]] as const) {
      const res = await call('POST', `/scenes/${idOf('Break')}/items`, { kind: 'media', asset: id, ...body });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.body).not.toContain(dir);
      expect(res.body).not.toContain('blobs');
    }
    expect(engine.inScene('Break')).toEqual(['OBS logo', 'Wave', 'Song', 'Clip']);
    const file = String(engine.input('OBS logo')!.settings.file);
    expect(fs.readFileSync(file)).toEqual(PNG);
    expect(engine.input('Wave')).toMatchObject({ kind: 'ffmpeg_source', settings: { looping: true } });
    expect(engine.input('Song')).toMatchObject({ kind: 'ffmpeg_source', settings: { looping: true, is_local_file: true } });
    expect(engine.input('Clip')).toMatchObject({ settings: { looping: true } });
    await call('POST', '/preview', { scene: idOf('Break') });
    // Its name is the person's, whatever is in it.
    expect((await state()).items.map((i) => [i.name, i.kind])).toEqual([['Clip', 'media'], ['Song', 'media'], ['Wave', 'media'], ['OBS logo', 'media']]);
    for (const id of [lut, 'nothing']) expect((await call('POST', `/scenes/${idOf('Break')}/items`, { kind: 'media', asset: id })).statusCode).toBe(404);
    // The same clip in another scene: with the same choice it is the one source; played once instead, it gets a
    // source of its own, and the one already in "Break" keeps starting again.
    expect((await call('POST', `/scenes/${idOf('Wide')}/items`, { kind: 'media', asset: clip, repeat: true })).statusCode).toBe(200);
    expect(engine.inScene('Wide')).toContain('Clip');
    expect((await call('POST', `/scenes/${idOf('Wide')}/items`, { kind: 'media', asset: clip, repeat: false })).statusCode).toBe(200);
    expect(engine.inScene('Wide')).toContain('Clip 2');
    expect(engine.input('Clip')).toMatchObject({ settings: { looping: true } });
    expect(engine.input('Clip 2')).toMatchObject({ settings: { looping: false } });
  });

  it('a web page, a text and a colour: placed for what they are; an address is in no answer and no audit entry', async () => {
    const scene = idOf('Wide');
    const web = await call('POST', `/scenes/${scene}/items`, { kind: 'web', url: `https://www.example.com/score?token=${KEY}` });
    expect(web.statusCode, web.body).toBe(200);
    expect(web.body).not.toContain(KEY);
    expect(lastAudit()?.detail).toBe('"Web page: www.example.com" added to scene "Wide"');
    expect(engine.input('Web page: www.example.com')!.settings).toMatchObject({ url: `https://www.example.com/score?token=${KEY}`, width: 1280, height: 720, reroute_audio: true });
    await call('POST', `/scenes/${scene}/items`, { kind: 'text', text: 'Back in\n5 minutes' });
    await call('POST', `/scenes/${scene}/items`, { kind: 'colour', colour: '#FF8000' });
    expect(engine.inScene('Wide')).toEqual(['Colour #ff8000', 'Stage camera (Relay)', 'Overlay: lower-third', 'Web page: www.example.com', 'Back in 5 minutes']);
    expect(engine.input('Colour #ff8000')!.settings.color).toBe(0xff0080ff);
    // The same words twice: the next free name.
    await call('POST', `/scenes/${scene}/items`, { kind: 'text', text: 'Back in 5 minutes' });
    expect(engine.input('Back in 5 minutes 2')).toBeTruthy();

    const overlay = await call('POST', `/scenes/${scene}/items`, { kind: 'web', url: `https://overlay.example.com/o/lower-third?key=${KEY}` });
    expect(overlay.statusCode).toBe(400);
    expect(overlay.json()).toEqual({ error: 'That is one of your overlays. Add it under Overlay: it needs no address there.', code: 'is_overlay' });
  });

  it('what is in a scene: hidden, shown, moved, removed', async () => {
    const [overlay, camera] = (await state()).items;
    const hidden = await call('PATCH', `/scenes/${idOf('Wide')}/items/${overlay!.id}`, { shown: false });
    expect(hidden.json<DeskState>().items.map((i) => [i.name, i.shown])).toEqual([['lower-third', false], ['Stage camera', true]]);
    expect(lastAudit()?.detail).toBe('"lower-third" in scene "Wide" hidden');
    const moved = await call('PATCH', `/scenes/${idOf('Wide')}/items/${camera!.id}`, { to: 0 });
    expect(moved.json<DeskState>().items.map((i) => i.id)).toEqual([camera!.id, overlay!.id]);
    const removed = await call('DELETE', `/scenes/${idOf('Wide')}/items/${overlay!.id}`);
    expect(removed.json<DeskState>().items.map((i) => i.id)).toEqual([camera!.id]);
    const gone = await call('PATCH', `/scenes/${idOf('Wide')}/items/${overlay!.id}`, { shown: true });
    expect(gone.statusCode).toBe(404);
    expect(gone.json()).toEqual({ error: 'That is not in the scene any more.', code: 'item_not_found' });
  });

  it('sound: a level, a mute, and how loud each one is now', async () => {
    const [camera] = (await state()).sound;
    const res = await call('PATCH', `/sound/${camera!.id}`, { levelDb: -12.5, muted: true });
    expect(res.json<DeskState>().sound[0]).toMatchObject({ name: 'Stage camera', levelDb: -12.5, muted: true });
    expect(lastAudit()).toMatchObject({ action: 'obs.sound', detail: 'sound of "Stage camera": -12.5 dB, muted' });
    // A slider being moved: one entry, with where it came to rest.
    const entries = () => services.repos.audit.list({ limit: 500 }).filter((e) => e.action === 'obs.sound');
    const before = entries().length;
    for (const levelDb of [-10, -8, -6]) await call('PATCH', `/sound/${camera!.id}`, { levelDb });
    expect(engine.input('Stage camera (Relay)')!.db).toBe(-6);
    await vi.waitFor(() => expect(entries()).toHaveLength(before + 1), 3000);
    expect(entries()[0]?.detail).toBe('sound of "Stage camera": -6 dB');
    engine.meters({ 'Stage camera (Relay)': 0.1 });
    await vi.waitFor(async () => expect((await call('GET', '/levels')).json()).toEqual({ levels: { [camera!.id]: -20 } }));
    engine.meters({ 'Stage camera (Relay)': 0 });
    await vi.waitFor(async () => expect((await call('GET', '/levels')).json()).toEqual({ levels: {} }));
    expect((await call('PATCH', '/sound/input-999', { muted: true })).statusCode).toBe(404);
  });

  it('a scene\'s picture: taken once for everyone who looks at the same moment', async () => {
    const before = fake.requests.filter((r) => r === 'GetSourceScreenshot').length;
    const all = await Promise.all([1, 2, 3].map(() => call('GET', `/scenes/${idOf('Wide')}/still.jpg`)));
    for (const res of all) {
      expect(res.statusCode).toBe(200);
      expect(res.headers).toMatchObject({ 'content-type': 'image/jpeg', 'cache-control': 'no-store' });
      expect(res.rawPayload).toEqual(FAKE_JPEG);
    }
    expect(fake.requests.filter((r) => r === 'GetSourceScreenshot').length).toBe(before + 1);
    expect((await call('GET', '/scenes/scene-999/still.jpg')).statusCode).toBe(404);
  });

  it('nobody signed in, no CSRF token, a role OBS is not for, a body that says anything else: refused, nothing changed', async () => {
    await state();
    const before = JSON.stringify([engine.scenes, engine.inputs, engine.program]);
    expect((await call('GET', '', undefined, {})).statusCode).toBe(401);
    expect((await call('POST', '/scenes', { name: 'X' }, { cookie: operator.cookie! })).json()).toMatchObject({ code: 'csrf' });
    const viewer = login('operator');
    const get = services.repos.users.get.bind(services.repos.users);
    const spy = vi.spyOn(services.repos.users, 'get').mockImplementation((id: string) => {
      const user = get(id);
      return user && id === viewer.user.id ? ({ ...user, role: 'viewer' } as unknown as typeof user) : user;
    });
    expect((await call('GET', '', undefined, viewer.headers)).statusCode).toBe(403);
    expect((await call('POST', '/take', { scene: idOf('Break'), transition: 'Cut' }, viewer.headers)).statusCode).toBe(403);
    spy.mockRestore();
    const scene = idOf('Wide');
    for (const [method, p, body] of [
      ['POST', '/scenes', { name: '' }],
      ['POST', '/scenes', { name: 'x'.repeat(81) }],
      ['PATCH', `/scenes/${scene}`, {}],
      ['PATCH', `/scenes/${scene}`, { to: -1 }],
      ['POST', '/preview', { scene, url: 'x' }],
      ['POST', `/scenes/${scene}/items`, { kind: 'media', file: '/etc/passwd' }],
      ['POST', `/scenes/${scene}/items`, { kind: 'camera', slot: '../../x' }],
      ['POST', `/scenes/${scene}/items`, { kind: 'web', url: 'file:///etc/passwd' }],
      ['POST', `/scenes/${scene}/items`, { kind: 'web', url: 'https://me:secret@www.example.com/' }],
      ['POST', `/scenes/${scene}/items`, { kind: 'text', text: '  ' }],
      ['POST', `/scenes/${scene}/items`, { kind: 'colour', colour: 'red' }],
      ['POST', `/scenes/${scene}/items`, { kind: 'browser_source', settings: {} }],
      ['PATCH', `/sound/input-1`, { levelDb: 99 }],
    ] as const) {
      const res = await call(method, p, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json(), JSON.stringify(body)).toMatchObject({ code: 'invalid' });
    }
    expect(JSON.stringify([engine.scenes, engine.inputs, engine.program])).toBe(before);
  });

  it('no address, key or path is in anything Relay keeps', () => {
    const all = `${logBufferOf(services)!.tail(5000).join('\n')}\n${JSON.stringify(services.repos.audit.list({ limit: 500 }))}`;
    expect(all).toContain('obs.source');
    expect(all).not.toContain(KEY);
    expect(all).not.toMatch(/\/blobs\/[0-9a-f]{2}\//);
  });

  it('video still starting inside, then not running: said plainly, and it works again once it is back', async () => {
    engine.notReady = true;
    engine.say('SceneListChanged');
    await vi.waitFor(async () => {
      const starting = await call('GET', '');
      expect(starting.statusCode).toBe(503);
      expect(starting.json()).toEqual({ error: 'Video is starting. Try again in a moment.', code: 'obs_unavailable' });
    });
    engine.notReady = false;
    await state();
    // The connection is lost (the engine was restarted): the next read opens another.
    for (const ws of fake.open()) ws.close();
    await waitFor(() => fake.open().length === 0, 5000, 'the connection to close');
    await vi.waitFor(async () => expect((await call('GET', '')).statusCode).toBe(200));

    await child.crash();
    for (const [method, p, body] of [['GET', '', undefined], ['GET', '/levels', undefined], ['POST', '/scenes', { name: 'Late' }]] as const) {
      const down = await call(method, p, body);
      expect(down.statusCode).toBe(503);
      expect(down.json()).toEqual({ error: 'Video is not running.', code: 'obs_unavailable' });
    }
  });
});

describe('the one connection to the engine', () => {
  it('is closed once nobody has asked for a while, and an engine that hangs is given up on', async () => {
    const { DeskLink } = await import('../../studio/desk-link.js');
    const fake = new FakeObs('engine', 'a password');
    await fake.ready();
    const engine = new FakeEngine(fake);
    engine.addScene('Wide');
    const link = new DeskLink({ status: () => ({ enabled: true, state: 'running' }) as never, config: { wsPort: fake.port } as never, wsPassword: () => 'a password' }, { idleMs: 60, timeoutMs: 150 });
    try {
      await link.run((ask) => ask('GetSceneList'));
      expect(fake.open()).toHaveLength(1);
      await waitFor(() => fake.open().length === 0, 5000, 'the idle connection to close');
      await link.run((ask) => ask('GetSceneList'));
      await expect(link.run(() => new Promise(() => undefined))).rejects.toThrow('Video did not answer in time.');
      await waitFor(() => fake.open().length === 0, 5000, 'the hung connection to close');
      await link.run((ask) => ask('GetSceneList')); // and it starts anew
    } finally {
      link.stop();
      await fake.close();
    }
  });
});

describe('Relay Pro has none of it', () => {
  it('every route answers 404 to an admin', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-desk-pro-'));
    vi.stubEnv('STUDIO', 'off');
    vi.stubEnv('RELAY_PRO_OBS', '');
    const services = await createServices(loadConfig({ DATA_DIR: path.join(dir, 'data'), TLS_MODE: 'off', LOG_LEVEL: 'fatal' }));
    const app = await buildApp(services, null);
    try {
      const user = services.repos.users.create({ username: 'admin-pro', passwordHash: 'x', role: 'admin' });
      const { record, token } = services.repos.authSessions.create(user.id, { ip: null, userAgent: null });
      const headers = { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken };
      for (const [method, p] of [['GET', ''], ['GET', '/levels'], ['GET', '/sources'], ['GET', '/scenes/a/still.jpg'], ['POST', '/scenes'], ['PATCH', '/scenes/a'], ['DELETE', '/scenes/a'], ['POST', '/preview'], ['POST', '/take'], ['POST', '/scenes/a/items'], ['PATCH', '/scenes/a/items/1'], ['DELETE', '/scenes/a/items/1'], ['PATCH', '/sound/a']] as const) {
        const res = await app.inject({ method, url: `${DESK_PATH}${p}`, headers, ...(method === 'GET' ? {} : { payload: {} }) });
        expect(res.statusCode, `${method} ${p}`).toBe(404);
      }
    } finally {
      vi.unstubAllEnvs();
      await app.close();
      await services.orchestrators.shutdown();
      closeAppDatabase(services);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
