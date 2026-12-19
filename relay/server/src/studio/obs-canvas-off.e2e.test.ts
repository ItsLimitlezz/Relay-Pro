// RELAY MAX, THE VERTICAL CANVAS SWITCHED OFF DURING A SHOW, END TO END: a real Relay
// (createServices + buildApp + the internal link, as main() builds them), a real MediaMTX and
// FFmpeg, and the stand-in CTD OBS (relay/tools/ctd-obs-stub) sending BOTH inputs while it reports
// software rendering with its vertical canvas on.
//
// Before it has said how it draws (as the real CTD OBS in its first seconds), its health is
// already read every half second. Then it reports "canvas off" and, like CTD OBS whose vertical output takes seconds to close,
// goes on sending the vertical input. What must happen (media/vertical-crop.ts, main.ts):
//   - Relay hears of the report within the second (its health is read every half second while
//     CTD OBS draws in software and sends the vertical input itself), not at the regular 5 s read;
//   - Relay publishes its own 720x1280 picture at once, without waiting for the old output;
//   - the stand-in, which unlike the real CTD OBS reconnects, is let in again: it wins as ever,
//     and Relay does NOT take the input back while it is on it. Nothing takes turns.
//
// The same again from a fresh start, for a switch-off in CTD OBS's first seconds: it already sends
// the vertical input and has not yet reported its renderer or its canvas. Relay must take over on
// its first full report ("software, canvas off") just the same.
//
// Skipped, with the reason, when MediaMTX or FFmpeg isn't there: run `npm run setup-tools`
// (./tools) or set MEDIAMTX_BIN and FFMPEG_BIN. About a minute.

import { existsSync } from 'node:fs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROFILE_ID, type FeedState } from '../../../shared/types.js';
import { loadConfig } from '../config.js';
import { buildApp } from '../http/app.js';
import { closeAppDatabase, createServices } from '../main.js';
import { udpPortFree } from '../media/mediamtx.js';
import { obsLocalOf, type ObsLocal } from '../media/obs-local.js';
import { verticalCropOf, WAITING_FOR_OBS, type VerticalCrop } from '../media/vertical-crop.js';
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
if (skip) console.log(`obs-canvas-off.e2e: skipped: ${skip}`);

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

// Two boots: the switch-off after "canvas on", and the switch-off in CTD OBS's first seconds.
describe.skipIf(!!skip).each([
  { early: false, when: 'after it reported "canvas on"' },
  { early: true, when: 'in its first seconds, before it said how it draws' },
])('Relay Max: the vertical canvas switched off while CTD OBS still sends the vertical input, $when', ({ early }) => {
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
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-max-canvasoff-'));
    childWebPort = await freePort();
    vi.stubEnv('RELAY_PRO_OBS', '1');
    vi.stubEnv('RELAY_PRO_OBS_CMD', STUB);
    vi.stubEnv('RELAY_PRO_OBS_WEB_PORT', String(childWebPort));
    vi.stubEnv('RELAY_PRO_OBS_WS_PORT', String(await freePort()));
    // For the stand-in only (CTD_OBS_* reaches the child): ask Relay often. It sends both inputs.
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

  const report = (body: Record<string, unknown>) => fetch(`http://127.0.0.1:${childWebPort}/__stub/health`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  if (early) {
    it('just started, sending the vertical input and not yet saying how it draws: its health is already read every half second', async () => {
      // As the real CTD OBS in its first seconds: /healthz answers, with no renderer in it yet. A
      // "canvas off" in that time must not wait for the regular read (every 5 s).
      await until(() => feed('landscape').online && feed('vertical').online && obsLocal.isPublishing(P, 'vertical') && obs.status().health !== null, 90_000, 'both inputs from CTD OBS and a first health read');
      expect(obs.status().health?.renderer).toBeUndefined();
      let reads = 0;
      obs.onHealth(() => reads++);
      await new Promise((r) => setTimeout(r, 2200));
      expect(reads).toBeGreaterThanOrEqual(3); // the regular read alone gives one at most in that time
    }, 120_000);
  } else {
    it('both canvases on without a graphics card: CTD OBS sends both inputs and Relay makes nothing', async () => {
      await report({ renderer: 'software', verticalCanvas: true });
      await until(() => obs.status().health?.renderer === 'software', 30_000, 'the health report');
      await until(() => feed('landscape').online && feed('vertical').online && obsLocal.isPublishing(P, 'landscape') && obsLocal.isPublishing(P, 'vertical'), 90_000, 'both inputs from CTD OBS');
      expect(feed('vertical').video).toMatchObject({ width: 720, height: 1280 });
      expect(crop.makes(P, 'vertical')).toBe(false);
      expect('verticalFromLandscape' in obs.status()).toBe(false);
    }, 120_000);
  }

  it('"canvas off" reported while its vertical output is still on the input: Relay hears of it within the second and publishes at once', async () => {
    const before = feed('vertical').since;
    const t0 = Date.now();
    // In its first seconds the first report that says how it draws says "off" as well.
    await report(early ? { renderer: 'software', verticalCanvas: false } : { verticalCanvas: false });
    await until(() => crop.makes(P, 'vertical'), 10_000, 'Relay’s encode to start');
    const startedMs = Date.now() - t0;
    // The regular health read is every 5 s; watched closely it is every half second.
    expect(startedMs).toBeLessThan(2000);
    // The old output was still there when Relay published: it did not wait for it to leave. And
    // while it is there, the status says "starting": the picture on the input is not Relay's yet.
    const tooSoon: unknown[] = [];
    await until(
      () => {
        const made = obs.status().verticalFromLandscape;
        if (obsLocal.isPublishing(P, 'vertical') && made?.state !== 'starting') tooSoon.push(made);
        return feed('vertical').online && feed('vertical').since !== before && !obsLocal.isPublishing(P, 'vertical');
      },
      30_000,
      'Relay’s picture on the vertical input',
    );
    expect(tooSoon).toEqual([]);
    await until(() => obs.status().verticalFromLandscape?.state === 'running', 10_000, 'the status to say "running"');
    const onlineMs = Date.now() - t0;
    console.log(`obs-canvas-off.e2e (${early ? 'first seconds' : 'after "canvas on"'}): "canvas off" reported -> Relay's encode started after ${startedMs} ms, its picture on the input after ${onlineMs} ms`);
    expect(feed('landscape').online).toBe(true);
    expect(obsLocal.isPublishing(P, 'landscape')).toBe(true); // the landscape input was never touched
  }, 120_000);

  it('the stand-in reconnects (the real CTD OBS does not): it wins as ever, and Relay does not take the input back', async () => {
    await until(() => obsLocal.isPublishing(P, 'vertical') && !crop.makes(P, 'vertical'), 60_000, 'the stand-in on the vertical input again');
    // Relay looks at the media server once a second: give it that look before reading when this publisher came.
    await new Promise((r) => setTimeout(r, 2500));
    const since = feed('vertical').since;
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      expect(crop.makes(P, 'vertical')).toBe(false);
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(obs.status().health?.verticalCanvas).toBe(false); // it still reports "off"
    expect(obs.status().verticalFromLandscape).toEqual({ state: 'waiting', message: WAITING_FOR_OBS });
    expect(feed('vertical').since).toBe(since); // one publisher the whole time: nothing took turns
    expect(services.orchestrators.get(P).state().status).toBe('offline');
  }, 120_000);
});
