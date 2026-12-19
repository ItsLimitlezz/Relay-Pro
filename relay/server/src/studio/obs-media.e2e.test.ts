// RELAY MAX END TO END: the whole path of the picture through the CTD OBS on the server, with a
// real Relay (createServices + buildApp + the internal link, as main() builds them), a real
// MediaMTX and FFmpeg, and the stand-in CTD OBS (relay/tools/ctd-obs-stub) as the child under R1's
// supervisor, acting as the real plugin does: it knows three variables and nothing else.
//
//   FFmpeg "camera" ──SRT, real key + passphrase──▶ an EXTRA feed (a guest feed slot)
//     ──loopback RTSP (rtspReadUrl, from GET /profiles/{id}/guest-feeds)──▶ the stand-in CTD OBS
//     ──composited, with a visible marker──▶ loopback SRT (srtUrl, from GET /profiles/{id}/ingest)
//     ──▶ the profile's own landscape and vertical inputs ──▶ Relay: online, 1280x720 and 720x1280,
//         fed by CTD OBS (server)
//
// The stand-in uses only the built-in token over the internal link. Everything is on loopback,
// test mode is on, there are no destinations.
//
// Then PART 3's live-safety fact, measured on the same rig: CTD OBS is the feed; when it stops,
// Relay waits the disconnect grace (15 s) and ends the show. That is today's behaviour, stated
// here so that a change (a holding picture, a longer grace) is a deliberate one.
//
// Skipped, with the reason, when MediaMTX or FFmpeg isn't there: run `npm run setup-tools`
// (./tools) or set MEDIAMTX_BIN and FFMPEG_BIN. About a minute.

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GuestFeedList } from '../../../shared/guest-feeds.js';
import { srtUrl } from '../../../shared/srt.js';
import { DEFAULT_PROFILE_ID, type FeedState } from '../../../shared/types.js';
import { guestFeedsOf } from '../api/guest-feeds.js';
import type { ObsBuiltinIngest } from '../api/obs-builtin.js';
import { LOCAL_OBS_APP_ID, LOCAL_OBS_TOKEN_NAME } from '../api/obs-local.js';
import { obsRelayFor } from '../api/obs-relay.js';
import type { ApiFeed, ApiIngest } from '../api/types.js';
import { loadConfig } from '../config.js';
import { buildApp } from '../http/app.js';
import { closeAppDatabase, createServices, DEFAULT_APP_SETTINGS } from '../main.js';
import { udpPortFree } from '../media/mediamtx.js';
import { obsLocalOf, type ObsLocal } from '../media/obs-local.js';
import { srtEncryptionOf } from '../media/srt-encryption.js';
import type { AppServices } from '../services.js';
import { startInternalLink } from './internal-link.js';
import { obsLinkOf, OBS_TOKEN_FILE, type ObsLink } from './obs-link.js';
import { obsOf, type Obs } from './obs.js';
import { DEFAULT_BACKOFF } from './supervisor.js';
import { freePort, waitFor } from './test-helpers.js';

const exe = process.platform === 'win32' ? '.exe' : '';
const FFMPEG = process.env.FFMPEG_BIN || path.resolve('tools', `ffmpeg${exe}`);
const MEDIAMTX = process.env.MEDIAMTX_BIN || path.resolve('tools', `mediamtx${exe}`);
const STUB = fileURLToPath(new URL('../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));
const missing = [!existsSync(MEDIAMTX) && `MediaMTX (${MEDIAMTX})`, !existsSync(FFMPEG) && `FFmpeg (${FFMPEG})`].filter(Boolean);
const skip = process.platform === 'win32' ? 'not on Windows (the stand-in is run as a script)' : missing.length ? `${missing.join(' and ')} not found: run \`npm run setup-tools\` or set MEDIAMTX_BIN and FFMPEG_BIN` : false;
if (skip) console.log(`obs-media.e2e: skipped: ${skip}`);

async function freeUdpPort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const p = 20_000 + Math.floor(Math.random() * 20_000);
    if (await udpPortFree(p)) return p;
  }
  throw new Error('no free UDP port');
}

function tcpConnects(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    s.setTimeout(2000, () => done(false));
  });
}

function otherAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}

async function until<T>(check: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out after ${ms / 1000} s waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The average colour of a w×h block at (x, y) of one frame read from `url`: [r, g, b]. */
function colourAt(url: string, x: number, y: number, w = 16, h = 16): Promise<[number, number, number]> {
  return new Promise((resolve, reject) => {
    execFile(
      FFMPEG,
      ['-hide_banner', '-loglevel', 'error', '-rw_timeout', '10000000', '-i', url, '-frames:v', '1', '-vf', `crop=${w}:${h}:${x}:${y},scale=1:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
      { encoding: 'buffer', timeout: 30_000, windowsHide: true },
      (err, stdout) => {
        if (err || stdout.length < 3) reject(new Error(`could not read a frame (${err ? 'FFmpeg failed' : 'no picture'})`));
        else resolve([stdout[0]!, stdout[1]!, stdout[2]!]);
      },
    );
  });
}

/** `ffmpeg -i <url> -t 1`: does a reader get the feed? */
function reads(args: string[], url: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(FFMPEG, ['-hide_banner', '-loglevel', 'error', ...args, '-i', url, '-t', '1', '-c', 'copy', '-f', 'null', '-'], { timeout: 20_000, windowsHide: true }, (err) => resolve(!err));
  });
}

const isMagenta = ([r, g, b]: [number, number, number]) => r > 180 && g < 90 && b > 180;
const isGreen = ([r, g, b]: [number, number, number]) => g > 130 && r < 90 && b < 90;

describe.skipIf(!!skip)('Relay Max end to end: camera → extra feed → CTD OBS on the server → the profile\'s inputs', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let internal: { SKP_RELAY_INTERNAL_URL: string; close(): Promise<void> };
  let obs: Obs;
  let link: ObsLink;
  let obsLocal: ObsLocal;
  let camera: ChildProcess;
  let rtmpPort: number;
  let srtPort: number;
  let rtspPort: number;
  let childWebPort: number;
  let guestSlot: string;
  const feedEvents: { at: number; feed: string; online: boolean }[] = [];
  const sessionEvents: { at: number; status: string }[] = [];

  const feed = (name: 'landscape' | 'vertical'): FeedState => services.media.feed(DEFAULT_PROFILE_ID, name);
  /** Straight to the child's web port: the stand-in's own state (never through Relay). */
  const stub = async (): Promise<Record<string, any>> => (await fetch(`http://127.0.0.1:${childWebPort}/__stub/state`)).json() as Promise<Record<string, any>>;
  const builtinSecret = () => fs.readFileSync(path.join(dir, 'obs-config', OBS_TOKEN_FILE), 'utf8').trim();
  const viaLink = async (route: string, bearer: string) => {
    const res = await fetch(`${internal.SKP_RELAY_INTERNAL_URL}${route}`, { headers: { authorization: `Bearer ${bearer}` } });
    return { status: res.status, text: await res.text() };
  };
  const outside = async (route: string, bearer: string) => {
    const res = await app.inject({ method: 'GET', url: `/api/v1${route}`, remoteAddress: '127.0.0.1', headers: { host: 'overlay.example.com', authorization: `Bearer ${bearer}` } });
    return { status: res.statusCode, text: res.body };
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-max-e2e-'));
    rtmpPort = await freePort();
    rtspPort = await freePort();
    srtPort = await freeUdpPort();
    childWebPort = await freePort();
    // What the container's environment is for a Relay Max install (R1 reads these itself).
    vi.stubEnv('RELAY_PRO_OBS', '1');
    vi.stubEnv('RELAY_PRO_OBS_CMD', STUB);
    vi.stubEnv('RELAY_PRO_OBS_WEB_PORT', String(childWebPort));
    vi.stubEnv('RELAY_PRO_OBS_WS_PORT', String(await freePort()));
    // For the stand-in only (CTD_OBS_* reaches the child): composite the camera's feed, ask Relay often.
    vi.stubEnv('CTD_OBS_STUB_INPUT_FEED', 'Camera');
    vi.stubEnv('CTD_OBS_STUB_RELAY_POLL_MS', '500');
    // The stand-in runs `ffmpeg` from PATH: the same FFmpeg as Relay's.
    vi.stubEnv('PATH', `${path.dirname(FFMPEG)}${path.delimiter}${process.env.PATH ?? ''}`);

    services = await createServices(
      loadConfig({
        DATA_DIR: dir,
        TLS_MODE: 'off',
        LOG_LEVEL: 'fatal',
        RELAY_EDITION: 'max',
        RTMP_PORT: String(rtmpPort),
        SRT_PORT: String(srtPort),
        SRTLA_PORT: '0',
        OBS_LOCAL_RTSP_PORT: String(rtspPort),
        MEDIAMTX_API_PORT: String(await freePort()),
        MEDIAMTX_HLS_PORT: String(await freePort()),
        MEDIAMTX_BIN: MEDIAMTX,
        FFMPEG_BIN: FFMPEG,
      }),
    );
    obs = obsOf(services)!;
    link = obsLinkOf(services)!;
    obsLocal = obsLocalOf(services)!;
    services.bus.on('feed', (f) => feedEvents.push({ at: Date.now(), feed: f.feed, online: f.online }));
    services.bus.on('session', (s) => sessionEvents.push({ at: Date.now(), status: s.status }));
    // As main(): the media server, the go-live engines, the app, the internal link, then the child.
    await services.media.start();
    await services.orchestrators.init();
    services.orchestrators.get(DEFAULT_PROFILE_ID).setTestMode(true); // test mode on; there are no destinations
    app = await buildApp(services, null);
    await app.ready();
    internal = await startInternalLink(services, app, { port: 0 });
    await link.sync();
    obs.start();
    await until(() => obs.status().state === 'running', 30_000, 'CTD OBS (the stand-in) to run');
  }, 90_000);

  afterAll(async () => {
    camera?.kill('SIGKILL');
    await services?.orchestrators.shutdown().catch(() => {});
    await obs?.stop().catch(() => {});
    link?.close();
    await services?.media.stop().catch(() => {});
    await internal?.close().catch(() => {});
    await app?.close().catch(() => {});
    if (services) closeAppDatabase(services);
    vi.unstubAllEnvs();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 90_000);

  it('server mode is on: the child runs under R1\'s supervisor with its three variables, its token and its marks', async () => {
    expect(obs.status()).toMatchObject({ enabled: true, forced: true, state: 'running', profileId: DEFAULT_PROFILE_ID });
    const state = await stub();
    expect(state.relay).toEqual({ url: internal.SKP_RELAY_INTERNAL_URL, tokenFile: path.join(dir, 'obs-config', OBS_TOKEN_FILE), token: 'readable', profile: DEFAULT_PROFILE_ID });
    expect(state.relay.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/);
    expect(fs.statSync(path.join(dir, 'obs-config', OBS_TOKEN_FILE)).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(dir, 'obs-config')).mode & 0o777).toBe(0o700);
    const token = services.repos.apiTokens.list().find((t) => t.name === LOCAL_OBS_TOKEN_NAME)!;
    expect(token.id).toBe(link.tokenId());
    // Both inputs of the profile it runs were marked when it was switched on.
    expect(obsLocal.marked(DEFAULT_PROFILE_ID)).toEqual(['landscape', 'vertical']);
    // It registered itself in the hub, as the plugin does, with that token.
    await until(() => services.apps.get(LOCAL_OBS_APP_ID), 15_000, 'the stand-in to register as ctd-obs-server');
    expect(services.apps.get(LOCAL_OBS_APP_ID)).toMatchObject({ id: LOCAL_OBS_APP_ID, tokenId: token.id, kind: 'ctd-obs-plugin' });
    expect((await stub()).link).toMatchObject({ connected: true, registered: true, appId: LOCAL_OBS_APP_ID, profile: DEFAULT_PROFILE_ID });
  });

  it('the RTSP listener is on 127.0.0.1 and on no other address of this machine', async () => {
    expect(obsLocal.rtsp()).toEqual({ enabled: true, port: rtspPort, reason: null });
    await until(() => tcpConnects('127.0.0.1', rtspPort), 10_000, 'the RTSP listener');
    const others = otherAddresses();
    for (const address of others) expect(await tcpConnects(address, rtspPort), `RTSP answers on ${address}`).toBe(false);
    const yml = fs.readFileSync(path.join(dir, 'mediamtx', 'mediamtx.yml'), 'utf8').split('\n');
    expect(yml).toContain('rtsp: true');
    expect(yml.filter((l) => l.startsWith('rtspAddress'))).toEqual([`rtspAddress: "127.0.0.1:${rtspPort}"`]);
    expect(yml).toContain('rtspTransports: [tcp]');
    if (others.length === 0) console.log('obs-media.e2e: this machine has no address but loopback; the config line is the proof here');
  });

  it('a camera publishes over SRT into an extra feed with the real key and passphrase', async () => {
    const guests = guestFeedsOf(services)!;
    const slot = await guests.create(DEFAULT_PROFILE_ID, 'Camera');
    guestSlot = slot.slot;
    const key = (await guests.ingestKey(DEFAULT_PROFILE_ID, slot.slot))!;
    const passphrase = srtEncryptionOf(services)!.passphrase();
    expect(passphrase).toBeTruthy(); // SRT encryption is on, as by default: loopback grants nothing by itself
    // A plain green picture, so that what comes out of CTD OBS can be recognised as this camera's.
    camera = spawn(
      FFMPEG,
      ['-hide_banner', '-nostdin', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'color=c=0x00C800:size=640x360:rate=30', '-re', '-f', 'lavfi', '-i', 'sine=frequency=700:sample_rate=48000',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-f', 'mpegts', srtUrl('127.0.0.1', srtPort, 'publish', `guest/${slot.slot}`, key, 120, passphrase)],
      { stdio: 'ignore', windowsHide: true },
    );
    await until(() => guests.feed(DEFAULT_PROFILE_ID, slot.slot)?.online === true, 30_000, 'the camera to be online in its feed');
    // Loopback grants nothing by itself: a sender on this machine with a wrong key, or without the
    // passphrase, is not let in.
    const refused = (url: string) =>
      new Promise<boolean>((resolve) =>
        execFile(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=64x64:rate=5', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'mpegts', url], { timeout: 20_000, windowsHide: true }, (err) => resolve(!!err)),
      );
    expect(await refused(srtUrl('127.0.0.1', srtPort, 'publish', 'live/landscape', 'not-the-key-of-anything-at-all', 120, passphrase))).toBe(true);
    expect(await refused(srtUrl('127.0.0.1', srtPort, 'publish', `guest/${slot.slot}`, key, 120, null))).toBe(true);
  }, 90_000);

  it('the stand-in, with only the built-in token over the internal link, finds the feed\'s rtspReadUrl and its two srtUrl outputs', async () => {
    const secret = builtinSecret();
    const feeds = JSON.parse((await viaLink(`/profiles/${DEFAULT_PROFILE_ID}/guest-feeds`, secret)).text) as GuestFeedList;
    const cam = feeds.guestFeeds.find((g) => g.slot === guestSlot)!;
    expect(cam.rtspReadUrl).toBe(`rtsp://ctdobs:${obsLocal.readPassword(`guest/${guestSlot}`)}@127.0.0.1:${rtspPort}/guest/${guestSlot}`);
    const ingest = JSON.parse((await viaLink(`/profiles/${DEFAULT_PROFILE_ID}/ingest`, secret)).text) as ObsBuiltinIngest;
    const passphrase = srtEncryptionOf(services)!.passphrase();
    for (const f of ingest.feeds) {
      expect(f.srtUrl).toBe(`srt://127.0.0.1:${srtPort}?streamid=publish:live/${f.feed}:key=${obsLocal.publishKey(DEFAULT_PROFILE_ID, f.feed)}&latency=20000&passphrase=${passphrase}`);
    }
    // And that is what the stand-in itself got and used: reading the feed, both outputs with an address.
    const state = await until(async () => {
      const s = await stub();
      return s.link?.input?.reading && s.link.outputs.landscape.address && s.link.outputs.vertical.address ? s : null;
    }, 30_000, 'the stand-in to have its feed and its outputs');
    expect(state.link.input).toMatchObject({ asked: 'Camera', feed: { slot: guestSlot, name: 'Camera', online: true }, reading: true, reason: null });
    expect(JSON.stringify(state)).not.toContain(secret);
    expect(JSON.stringify(state)).not.toContain(obsLocal.readPassword(`guest/${guestSlot}`)!);
  }, 60_000);

  it('Relay shows both inputs online with the expected sizes, fed by CTD OBS (server)', async () => {
    // The stand-in starts its outputs anew when it gets its input (test pattern → the camera), so
    // wait for the picture that stays: both inputs online with their tracks known, published by
    // the local OBS, and the same publishers a moment later.
    const settled = () => (['landscape', 'vertical'] as const).every((n) => feed(n).online && feed(n).video && feed(n).audio && obsLocal.isPublishing(DEFAULT_PROFILE_ID, n));
    await until(
      async () => {
        if (!settled() || !(await stub()).link?.input?.reading) return false;
        const since = [feed('landscape').since, feed('vertical').since].join();
        await new Promise((r) => setTimeout(r, 2000));
        return settled() && [feed('landscape').since, feed('vertical').since].join() === since;
      },
      90_000,
      'both inputs to be online and steady',
    );
    expect(feed('landscape').video).toMatchObject({ codec: 'h264', width: 1280, height: 720 });
    expect(feed('vertical').video).toMatchObject({ codec: 'h264', width: 720, height: 1280 });
    expect(feed('landscape').audio?.codec).toBe('aac');
    const inputs = obsLocal.inputs(DEFAULT_PROFILE_ID).inputs;
    for (const name of ['landscape', 'vertical'] as const) expect(inputs[name]).toMatchObject({ feed: name, fedBy: 'ctd-obs-server', publishing: true });
    // The same for a dashboard, over the API.
    const status = services.repos.apiTokens.create({ name: 'dashboard', scopes: ['status:read'], createdBy: 'admin' }).secret;
    const seen = JSON.parse((await outside(`/profiles/${DEFAULT_PROFILE_ID}/obs/local`, status)).text) as { inputs: Record<string, { fedBy: string; publishing: boolean }> };
    expect(seen.inputs.landscape).toMatchObject({ fedBy: 'ctd-obs-server', publishing: true });
    expect(seen.inputs.vertical).toMatchObject({ fedBy: 'ctd-obs-server', publishing: true });
    // The child reports them live too, and its health is what R1's status shows.
    const health = (await until(async () => ((await stub()).health.outputs.landscape === 'live' && (await stub()).health.outputs.vertical === 'live' ? stub() : null), 30_000, 'the stand-in to report both outputs live')).health;
    expect(health.outputs).toEqual({ landscape: 'live', vertical: 'live' });
  }, 120_000);

  it('the picture is the camera\'s, composited by the stand-in: its marker is on it, in both outputs', async () => {
    // Relay reads its own input the way a push does (internal reader, RTMP on loopback).
    const landscape = services.media.readUrl(DEFAULT_PROFILE_ID, 'landscape');
    const vertical = services.media.readUrl(DEFAULT_PROFILE_ID, 'vertical');
    // The marker: a solid magenta block top left, an eighth of the canvas (160×90 of 1280×720, 90×160 of 720×1280).
    expect(isMagenta(await colourAt(landscape, 40, 30)), 'landscape marker').toBe(true);
    expect(isMagenta(await colourAt(vertical, 30, 60)), 'vertical marker').toBe(true);
    // Outside it: the camera's green, scaled into the canvas (letterboxed in the vertical one).
    expect(isGreen(await colourAt(landscape, 640, 360)), 'landscape picture').toBe(true);
    expect(isGreen(await colourAt(vertical, 360, 640)), 'vertical picture').toBe(true);
    const [r, g, b] = await colourAt(vertical, 360, 1200); // below the letterboxed picture: black, not the test pattern
    expect(r + g + b).toBeLessThan(90);
  }, 120_000);

  it('a paired-style token gets the old answers; the built-in token is refused off the internal link', async () => {
    const paired = services.repos.apiTokens.create({ name: 'CTD OBS plugin (Studio PC)', scopes: ['status:read', 'chat:read', 'ingest:read', 'apps:read', 'apps:write', 'obs:write'], createdBy: 'admin' }).secret;
    const own = await services.media.ingestKeys(DEFAULT_PROFILE_ID);
    for (const ask of [outside, viaLink]) {
      const ingest = JSON.parse((await ask(`/profiles/${DEFAULT_PROFILE_ID}/ingest`, paired)).text) as ApiIngest;
      expect(ingest.serverUrl).toMatch(new RegExp(`^rtmp://[^/]+:${rtmpPort}/live$`));
      expect(ingest.feeds[0]!.streamKey).toBe(`landscape?key=${own.landscape}`);
      expect(ingest.feeds[0]!.srtUrl).toContain(`streamid=publish:live/landscape:key=${own.landscape}&`);
      expect(ingest.feeds[0]!).not.toHaveProperty('srtUrlReason');
      const guests = await ask(`/profiles/${DEFAULT_PROFILE_ID}/guest-feeds`, paired);
      const status = await ask('/status', paired);
      for (const text of [JSON.stringify(ingest), guests.text, status.text]) {
        for (const never of ['rtspReadUrl', 'ctdobs', obsLocal.publishKey(DEFAULT_PROFILE_ID, 'landscape')!, obsLocal.readPassword(`guest/${guestSlot}`)!]) expect(text).not.toContain(never);
      }
      expect((JSON.parse(status.text) as { feeds: ApiFeed[] }).feeds.map((f) => f.online)).toEqual([true, true]);
    }
    const refused = await outside('/status', builtinSecret());
    expect(refused.status).toBe(403);
    expect(JSON.parse(refused.text)).toMatchObject({ code: 'internal_only' });
  });

  it('the loop guard holds: its own outputs are never offered as feeds, and the auth hook refuses to read them back', async () => {
    const secret = builtinSecret();
    const status = JSON.parse((await viaLink('/status', secret)).text) as { feeds: ApiFeed[] };
    expect(status.feeds.map((f) => [f.feed, f.online])).toEqual([['landscape', true], ['vertical', true]]);
    for (const f of status.feeds) expect(f).not.toHaveProperty('rtspReadUrl');
    const everything = [await viaLink('/status', secret), await viaLink(`/profiles/${DEFAULT_PROFILE_ID}/guest-feeds`, secret), await viaLink(`/profiles/${DEFAULT_PROFILE_ID}/ingest`, secret)].map((a) => a.text).join('\n');
    expect(everything).not.toMatch(/rtsp:\/\/[^"]*\/live\/(landscape|vertical)/);
    // With the real binaries: the extra feed is readable with its password, the inputs it feeds are not.
    const rtsp = (p: string) => `rtsp://ctdobs:${obsLocal.readPassword(p)}@127.0.0.1:${rtspPort}/${p}`;
    expect(await reads(['-rtsp_transport', 'tcp'], rtsp(`guest/${guestSlot}`))).toBe(true);
    expect(await reads(['-rtsp_transport', 'tcp'], rtsp('live/landscape'))).toBe(false);
    expect(await reads(['-rtsp_transport', 'tcp'], rtsp('live/vertical'))).toBe(false);
    // And "where OBS streams from" did not take the child's loopback address for an OBS to dial.
    const relay = obsRelayFor(services);
    expect(await relay.detectHost(DEFAULT_PROFILE_ID)).toBeNull();
    expect(relay.settings().lastSeenHost).toBeNull();
  }, 120_000);

  // ---- PART 3: the live-safety fact, measured -------------------------------------------------

  it('TODAY\'S BEHAVIOUR when CTD OBS stops mid-show: Relay waits the disconnect grace (15 s), then ends the show; it does not start again by itself', async () => {
    // The numbers this is about. A change of any of them is a decision (holding picture, longer grace: pending with the owner).
    expect(DEFAULT_APP_SETTINGS.disconnectGraceSec).toBe(15);
    expect(DEFAULT_BACKOFF).toEqual({ initialMs: 1000, maxMs: 30_000, resetAfterMs: 60_000 });
    const engine = services.orchestrators.get(DEFAULT_PROFILE_ID);
    expect(engine.state()).toMatchObject({ status: 'offline', autoGoLive: false, testMode: true }); // CTD OBS sending did not start a show
    await engine.start('manual'); // someone presses Go live (test mode, no destinations)
    expect(engine.state().status).toBe('live');

    // 1. CTD OBS crashes once and R1's supervisor brings it back: the show goes on.
    const before = { landscape: feed('landscape').since, vertical: feed('vertical').since };
    feedEvents.length = 0;
    const crashedAt = Date.now();
    await fetch(`http://127.0.0.1:${childWebPort}/__stub/crash`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    await until(() => obs.status().state === 'running' && obs.status().restarts >= 1, 30_000, 'the supervisor to restart CTD OBS');
    const runningAt = Date.now();
    // The new CTD OBS publishes again: each input has a new publisher (a new `since`).
    await until(() => (['landscape', 'vertical'] as const).every((n) => feed(n).online && feed(n).since !== before[n]), 60_000, 'both inputs to be fed by the restarted CTD OBS');
    const backAt = Date.now();
    const wentOffline = feedEvents.filter((e) => !e.online);
    const noFeedMs = wentOffline.length ? backAt - Math.min(...wentOffline.map((e) => e.at)) : 0;
    expect(engine.state().status).toBe('live'); // it was back inside the grace
    expect(backAt - crashedAt).toBeLessThan(DEFAULT_APP_SETTINGS.disconnectGraceSec * 1000);

    // 2. CTD OBS stops and stays away (here: an admin's stop; the same as a crash loop whose backoff
    //    has grown past the grace, or a start that takes longer than it).
    sessionEvents.length = 0;
    feedEvents.length = 0;
    const stoppedAt = Date.now();
    await obs.stopNow();
    await until(() => !feed('landscape').online && !feed('vertical').online, 30_000, 'both inputs to go offline');
    const goneAt = Date.now();
    expect(engine.state().status).toBe('live'); // still live: the grace runs
    await new Promise((r) => setTimeout(r, 12_000));
    expect(engine.state().status).toBe('live'); // 12 s in: still live
    await until(() => engine.state().status === 'offline', 15_000, 'the show to end');
    const endedAt = Date.now();
    const waited = endedAt - goneAt;
    expect(waited).toBeGreaterThan(13_500);
    expect(waited).toBeLessThan(19_000);

    // 3. CTD OBS comes back and sends again: nothing goes live by itself (auto go-live is off for the profile it feeds).
    await obs.startNow();
    await until(() => feed('landscape').online && feed('vertical').online, 60_000, 'both inputs to be online again');
    await new Promise((r) => setTimeout(r, 1500));
    expect(engine.state()).toMatchObject({ status: 'offline', autoGoLive: false });

    console.log(
      [
        'obs-media.e2e, PART 3, measured:',
        `  crash → the supervisor has CTD OBS running again (1 s backoff, first restart): ${((runningAt - crashedAt) / 1000).toFixed(1)} s`,
        `  crash → both inputs fed again by the restarted CTD OBS (the show went on): ${((backAt - crashedAt) / 1000).toFixed(1)} s; Relay saw ${wentOffline.length ? `an input offline for up to ${(noFeedMs / 1000).toFixed(1)} s` : 'no input go offline (the new publisher took over before MediaMTX gave the dead one up)'}`,
        `  stop → Relay sees both inputs offline: ${((goneAt - stoppedAt) / 1000).toFixed(1)} s`,
        `  inputs offline → the show ended on every destination (disconnect grace): ${(waited / 1000).toFixed(1)} s`,
        '  CTD OBS back and sending → the show stays ended (auto go-live is off for the profile it feeds)',
      ].join('\n'),
    );
  }, 240_000);
});
