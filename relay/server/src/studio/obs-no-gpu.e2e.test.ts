// RELAY MAX WITHOUT A GRAPHICS CARD, END TO END: a real Relay (createServices + buildApp + the
// internal link, as main() builds them), a real MediaMTX and FFmpeg, and the stand-in CTD OBS
// (relay/tools/ctd-obs-stub) in its `--no-gpu` mode: /healthz says software rendering with the
// vertical canvas off, and it sends landscape only.
//
//   the stand-in CTD OBS ──loopback SRT (srtUrl, from GET /profiles/{id}/ingest)──▶ landscape input
//     ──Relay's own FFmpeg: centre 9:16 column, 720x1280 (media/vertical-crop.ts)──▶ vertical input
//
// What it shows that the unit tests can't: the parts as main.ts wires them. The media server's auth
// hook takes the key of Relay's own picture beside the guest routes' keys, the status of CTD OBS
// (GET /api/system/obs) says what Relay is doing, and auto go-live does not count the made input.
//
// Skipped, with the reason, when MediaMTX or FFmpeg isn't there: run `npm run setup-tools`
// (./tools) or set MEDIAMTX_BIN and FFMPEG_BIN. About half a minute.

import { existsSync } from 'node:fs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { VERTICAL_FROM_LANDSCAPE_TEXT, type ServerObsStatus } from '../../../shared/server-obs.js';
import { DEFAULT_PROFILE_ID, type FeedState } from '../../../shared/types.js';
import { loadConfig } from '../config.js';
import { buildApp } from '../http/app.js';
import { closeAppDatabase, createServices } from '../main.js';
import { udpPortFree } from '../media/mediamtx.js';
import { obsLocalOf, type ObsLocal } from '../media/obs-local.js';
import { verticalCropOf, type VerticalCrop } from '../media/vertical-crop.js';
import type { AppServices } from '../services.js';
import { startInternalLink } from './internal-link.js';
import { obsLinkOf, type ObsLink } from './obs-link.js';
import { obsOf, type Obs } from './obs.js';
import { freePort } from './test-helpers.js';

const exe = process.platform === 'win32' ? '.exe' : '';
const FFMPEG = process.env.FFMPEG_BIN || path.resolve('tools', `ffmpeg${exe}`);
const MEDIAMTX = process.env.MEDIAMTX_BIN || path.resolve('tools', `mediamtx${exe}`);
const STUB = fileURLToPath(new URL('../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));
const missing = [!existsSync(MEDIAMTX) && `MediaMTX (${MEDIAMTX})`, !existsSync(FFMPEG) && `FFmpeg (${FFMPEG})`].filter(Boolean);
const skip = process.platform === 'win32' ? 'not on Windows (the stand-in is run as a script)' : missing.length ? `${missing.join(' and ')} not found: run \`npm run setup-tools\` or set MEDIAMTX_BIN and FFMPEG_BIN` : '';
if (skip) console.log(`obs-no-gpu.e2e: skipped: ${skip}`);

async function freeUdpPort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const p = 20_000 + Math.floor(Math.random() * 20_000);
    if (await udpPortFree(p)) return p;
  }
  throw new Error('no free UDP port');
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

describe.skipIf(!!skip)('Relay Max without a graphics card: CTD OBS sends landscape, Relay makes vertical', () => {
  let dir: string;
  let services: AppServices;
  let app: FastifyInstance;
  let internal: { close(): Promise<void> };
  let obs: Obs;
  let link: ObsLink;
  let obsLocal: ObsLocal;
  let crop: VerticalCrop;
  let childWebPort: number;
  const P = DEFAULT_PROFILE_ID;
  const feed = (name: 'landscape' | 'vertical'): FeedState => services.media.feed(P, name);
  const stub = async (): Promise<Record<string, any>> => (await fetch(`http://127.0.0.1:${childWebPort}/__stub/state`)).json() as Promise<Record<string, any>>;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-max-nogpu-'));
    childWebPort = await freePort();
    vi.stubEnv('RELAY_PRO_OBS', '1');
    vi.stubEnv('RELAY_PRO_OBS_CMD', STUB);
    vi.stubEnv('RELAY_PRO_OBS_WEB_PORT', String(childWebPort));
    vi.stubEnv('RELAY_PRO_OBS_WS_PORT', String(await freePort()));
    // For the stand-in only (CTD_OBS_* reaches the child): no graphics card, and ask Relay often.
    vi.stubEnv('CTD_OBS_STUB_NO_GPU', '1');
    vi.stubEnv('CTD_OBS_STUB_RELAY_POLL_MS', '500');
    vi.stubEnv('PATH', `${path.dirname(FFMPEG)}${path.delimiter}${process.env.PATH ?? ''}`);

    services = await createServices(
      loadConfig({
        DATA_DIR: dir,
        TLS_MODE: 'off',
        LOG_LEVEL: 'fatal',
        RELAY_EDITION: 'max',
        RTMP_PORT: String(await freePort()),
        SRT_PORT: String(await freeUdpPort()),
        SRTLA_PORT: '0',
        OBS_LOCAL_RTSP_PORT: String(await freePort()),
        MEDIAMTX_API_PORT: String(await freePort()),
        MEDIAMTX_HLS_PORT: String(await freePort()),
        MEDIAMTX_BIN: MEDIAMTX,
        FFMPEG_BIN: FFMPEG,
      }),
    );
    obs = obsOf(services)!;
    link = obsLinkOf(services)!;
    obsLocal = obsLocalOf(services)!;
    crop = verticalCropOf(services)!;
    // As main(): the media server, Relay's own vertical picture, the go-live engines, the app, the internal link, then the child.
    await services.media.start();
    crop.start();
    await services.orchestrators.init();
    services.orchestrators.get(P).setTestMode(true); // test mode on; there are no destinations
    app = await buildApp(services, null);
    await app.ready();
    internal = await startInternalLink(services, app, { port: 0 });
    await link.sync();
    obs.start();
    await until(() => obs.status().state === 'running', 30_000, 'CTD OBS (the stand-in) to run');
  }, 90_000);

  afterAll(async () => {
    await services?.orchestrators.shutdown().catch(() => {});
    await crop?.stop().catch(() => {});
    await obs?.stop().catch(() => {});
    link?.close();
    await services?.media.stop().catch(() => {});
    await internal?.close().catch(() => {});
    await app?.close().catch(() => {});
    if (services) closeAppDatabase(services);
    vi.unstubAllEnvs();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 90_000);

  it('CTD OBS reports software rendering with the vertical canvas off, and sends landscape only', async () => {
    const health = await until(() => (obs.status().health?.renderer ? obs.status().health : null), 30_000, 'the health report');
    expect(health).toMatchObject({ renderer: 'software', verticalCanvas: false });
    await until(() => feed('landscape').online && obsLocal.isPublishing(P, 'landscape'), 60_000, 'the landscape input from CTD OBS');
    expect((await stub()).publishers.map((p: { name: string }) => p.name)).toEqual(['landscape']);
    expect(obs.status().health?.outputs.vertical).toBe('off');
  }, 120_000);

  it('Relay makes the vertical input by itself: online, 720x1280 H.264, not published by CTD OBS', async () => {
    await until(() => feed('vertical').online && feed('vertical').video?.width, 60_000, 'the vertical input made by Relay');
    expect(feed('vertical').video).toMatchObject({ codec: 'h264', width: 720, height: 1280 });
    expect(feed('landscape').video).toMatchObject({ codec: 'h264', width: 1280, height: 720 });
    expect(feed('vertical').audio?.codec).toBe('aac');
    expect(crop.makes(P, 'vertical')).toBe(true);
    expect(obsLocal.isPublishing(P, 'vertical')).toBe(false);
    expect(obsLocal.isPublishing(P, 'landscape')).toBe(true); // Relay's picture took nothing from CTD OBS
    // The input is still linked to CTD OBS on this server: Unlink on its feed card is what stops Relay's picture.
    expect(obsLocal.isMarked(P, 'vertical')).toBe(true);
  }, 120_000);

  it('the status says so, in words the card shows, and it holds no key or address', async () => {
    const status = obs.status() as ServerObsStatus;
    expect(status.verticalFromLandscape).toEqual({ state: 'running', message: null });
    expect(VERTICAL_FROM_LANDSCAPE_TEXT).toBe('Vertical made by Relay from landscape (no graphics card)');
    const text = JSON.stringify(status);
    expect(text).not.toMatch(/rtmp:|srt:|key=|pass=/);
  });

  it('the picture stays: the same two publishers a few seconds later, and the show did not start by itself', async () => {
    const since = [feed('landscape').since, feed('vertical').since].join();
    await new Promise((r) => setTimeout(r, 5000));
    expect([feed('landscape').since, feed('vertical').since].join()).toBe(since);
    expect(feed('vertical').online).toBe(true);
    expect(services.orchestrators.get(P).state().status).toBe('offline');
  }, 30_000);

  it('unlinking the vertical input stops Relay’s picture at once; linking it brings it back', async () => {
    await obsLocal.setMarked(P, { vertical: false });
    await until(() => !crop.makes(P, 'vertical') && !feed('vertical').online, 30_000, 'the vertical input to go offline');
    expect('verticalFromLandscape' in obs.status()).toBe(false);
    expect(feed('landscape').online).toBe(true);
    await obsLocal.setMarked(P, { vertical: true });
    await until(() => feed('vertical').online && crop.makes(P, 'vertical'), 60_000, 'the vertical input made by Relay again');
    expect(obs.status().verticalFromLandscape?.state).toMatch(/starting|running/);
  }, 120_000);

  it('the vertical canvas is switched on and off again: Relay hears of it within the second, not at its next 5 s read', async () => {
    const report = (body: Record<string, unknown>) => fetch(`http://127.0.0.1:${childWebPort}/__stub/health`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    await until(() => feed('vertical').online && crop.makes(P, 'vertical'), 60_000, 'the vertical input made by Relay');
    // main.ts asks CTD OBS again at once when the vertical input of its profile goes offline.
    let looked = 0;
    const lookSoon = obs.lookSoon.bind(obs);
    obs.lookSoon = () => {
      looked++;
      lookSoon();
    };
    // On: CTD OBS reports its canvas on. Relay's picture stops (here CTD OBS sends nothing in its
    // place: the stand-in only reports), so the vertical input goes offline.
    await report({ verticalCanvas: true });
    await until(() => !crop.makes(P, 'vertical') && !feed('vertical').online, 30_000, 'Relay’s picture to stop');
    expect('verticalFromLandscape' in obs.status()).toBe(false);
    await until(() => looked > 0, 5000, 'Relay to look at CTD OBS again when the vertical input went offline');
    // Off again, as someone switching the canvas off live: the plugin has stopped its output, then /healthz says false.
    const t0 = Date.now();
    await report({ verticalCanvas: false });
    await until(() => crop.makes(P, 'vertical'), 10_000, 'Relay’s picture to start again');
    const startedMs = Date.now() - t0;
    await until(() => feed('vertical').online, 30_000, 'the vertical input made by Relay again');
    const onlineMs = Date.now() - t0;
    console.log(`obs-no-gpu.e2e: canvas reported off -> Relay's encode started after ${startedMs} ms, vertical input online after ${onlineMs} ms`);
    // The burst of early reads is every half second: well under the 5 s of the regular read plus Relay's own 2 s look.
    expect(startedMs).toBeLessThan(2000);
    await report({ verticalCanvas: null });
    obs.lookSoon = lookSoon;
  }, 120_000);

  it('CTD OBS stops: the landscape input goes offline and Relay’s picture ends with it', async () => {
    await obs.stopNow();
    await until(() => !feed('landscape').online && !feed('vertical').online, 60_000, 'both inputs to go offline');
    expect(crop.makes(P, 'vertical')).toBe(false);
  }, 120_000);
});
