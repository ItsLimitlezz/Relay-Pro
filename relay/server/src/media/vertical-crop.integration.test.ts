// Vertical made by Relay from landscape, with a real MediaMTX and FFmpeg through Relay's own media
// server and auth hook, wired as main.ts wires it (media/vertical-crop.ts). What only the real
// binaries can show:
//
// - "CTD OBS" sends 1280x720 landscape over loopback SRT with its own key, with its vertical canvas
//   off and software rendering: the profile's Vertical input comes online by itself, as 720x1280
//   H.264 with the landscape's sound;
// - CTD OBS then sends vertical itself (the canvas was turned on): MediaMTX lets it take the input,
//   Relay's encode is told to stop in that same auth call and does not come back, so the two never
//   take the input from each other in turns;
// - CTD OBS stops its vertical output and says the canvas is off again: Relay's picture returns;
// - the landscape input going offline ends Relay's picture;
// - no key and no read password is in anything Relay logged.
//
// Skipped when the tools aren't there: run `npm run setup-tools` (./tools) or set MEDIAMTX_BIN and
// FFMPEG_BIN.

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { srtUrl } from '../../../shared/srt.js';
import { DEFAULT_PROFILE_ID, type Feed } from '../../../shared/types.js';
import type { AppConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { createSecretBox } from '../security/secretbox.js';
import type { MediaServer } from '../services.js';
import { freePort, waitFor } from '../studio/test-helpers.js';
import { createMediaServer, udpPortFree, type RouteAuth } from './mediamtx.js';
import { OBS_LOCAL_SECRET_SCOPE, ObsLocal } from './obs-local.js';
import { captureLogger } from './test-helpers.js';
import { VERTICAL_CROP_KBPS, VerticalCrop, WAITING_FOR_LANDSCAPE, WAITING_FOR_OBS, type VerticalCropObs } from './vertical-crop.js';

const exe = process.platform === 'win32' ? '.exe' : '';
const FFMPEG = process.env.FFMPEG_BIN || path.resolve('tools', `ffmpeg${exe}`);
const FFPROBE = process.env.FFPROBE_BIN || path.join(path.dirname(FFMPEG), `ffprobe${exe}`);
const MEDIAMTX = process.env.MEDIAMTX_BIN || path.resolve('tools', `mediamtx${exe}`);
const available = existsSync(FFMPEG) && existsSync(MEDIAMTX) && existsSync(FFPROBE);
const P = DEFAULT_PROFILE_ID;

async function freeUdpPort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const p = 20_000 + Math.floor(Math.random() * 20_000);
    if (await udpPortFree(p)) return p;
  }
  throw new Error('no free UDP port');
}

/** The streams of what a reader gets: "h264 720x1280", "aac". */
function streams(url: string): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', url], { timeout: 30_000, windowsHide: true }, (_err, stdout) => {
      try {
        const got = JSON.parse(stdout) as { streams?: { codec_name?: string; width?: number; height?: number }[] };
        resolve((got.streams ?? []).map((s) => (s.width ? `${s.codec_name} ${s.width}x${s.height}` : String(s.codec_name))).sort());
      } catch {
        resolve([]);
      }
    });
  });
}

/** The frame rate the video on an input declares to a reader ("30/1"). */
function declaredRate(url: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', url], { timeout: 30_000, windowsHide: true }, (_err, stdout) => resolve(String(stdout).trim()));
  });
}

/** The video bitrate on an input, in kbit/s, over the next `seconds` of it as a reader gets it. */
function videoKbps(url: string, seconds = 4): Promise<number> {
  return new Promise((resolve) => {
    execFile(
      FFPROBE,
      ['-v', 'error', '-select_streams', 'v:0', '-read_intervals', `%+${seconds}`, '-show_entries', 'packet=size', '-of', 'csv=p=0', url],
      { timeout: 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (_err, stdout) => {
        const bytes = String(stdout).split('\n').reduce((sum, line) => sum + (Number.parseInt(line, 10) || 0), 0);
        resolve(Math.round((bytes * 8) / seconds / 1000));
      },
    );
  });
}

/**
 * How many slices each picture on an input is cut into (H.264), over the next 4 s of it (a reader
 * gets the sound at once, and the video from the next keyframe on). A slice whose first bit after
 * the NAL header is 1 begins at the picture's first block: a new picture.
 */
function slicesPerPicture(url: string): Promise<number> {
  return new Promise((resolve) => {
    execFile(FFMPEG, ['-v', 'error', '-i', url, '-t', '4', '-map', '0:v:0', '-c', 'copy', '-f', 'h264', '-'], { timeout: 60_000, windowsHide: true, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }, (_err, out) => {
      let slices = 0;
      let pictures = 0;
      for (let i = out.indexOf('\0\0\x01', 0, 'latin1'); i >= 0 && i + 4 < out.length; i = out.indexOf('\0\0\x01', i + 3, 'latin1')) {
        const type = out[i + 3]! & 0x1f;
        if (type !== 1 && type !== 5) continue;
        slices += 1;
        if (out[i + 4]! & 0x80) pictures += 1;
      }
      resolve(pictures ? slices / pictures : 0);
    });
  });
}

/**
 * What streams() says, read again until the wanted video is there (30 s at most). A reader that connects just
 * after the publisher on an input changed can get the video before its size is known ("h264"), or
 * a last moment of the picture before.
 */
async function streamsWith(url: string, video: string): Promise<string[]> {
  let seen: string[] = [];
  for (const until = Date.now() + 30_000; Date.now() < until; ) {
    seen = await streams(url);
    if (seen.includes(video)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  return seen;
}

describe.skipIf(!available)('vertical made by Relay from landscape, with a real MediaMTX and FFmpeg', () => {
  let tmp: string;
  let media: MediaServer;
  let obsLocal: ObsLocal;
  let crop: VerticalCrop;
  let srtPort: number;
  const senders: ChildProcess[] = [];
  const cap = captureLogger();
  const obs: VerticalCropObs = { enabled: true, state: 'running', profileId: P, health: { renderer: 'software', verticalCanvas: false } };
  const secrets: string[] = [];

  /** What CTD OBS does: SRT from loopback, with its own key for that input. */
  function obsSends(feed: Feed, size: string): ChildProcess {
    const key = obsLocal.publishKey(P, feed)!;
    secrets.push(key);
    const proc = spawn(
      FFMPEG,
      [
        '-hide_banner', '-loglevel', 'error', '-re',
        '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`,
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
        // A keyframe every 2 s, as CTD OBS sends: Relay's encode looks at its input for 1 s before it
        // starts, so about half of its starts see no keyframe in that time and learn no frame rate.
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '60', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k',
        '-f', 'mpegts', srtUrl('127.0.0.1', srtPort, 'publish', `live/${feed}`, key, 120, null),
      ],
      { stdio: 'ignore', windowsHide: true },
    );
    senders.push(proc);
    return proc;
  }

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ctd-vertical-crop-'));
    const rtmpPort = await freePort();
    srtPort = await freeUdpPort();
    const config = { dataDir: tmp, rtmpPort, srtPort, srtlaPort: 0, mediamtxApiPort: await freePort(), mediamtxBin: MEDIAMTX, ffmpegBin: FFMPEG, obsLocalRtspPort: await freePort() } as AppConfig;
    const repos = createRepos(openDatabase(':memory:'), createSecretBox(crypto.randomBytes(32)));
    const bus = new EventBus();
    obsLocal = new ObsLocal({ secrets: repos.secrets.scoped(OBS_LOCAL_SECRET_SCOPE), settings: repos.settings, log: cap.log, server: () => ({ enabled: true, profileId: P }) });
    // As main.ts: the crop asks the same parts, and the auth hook asks the crop for its key.
    crop = new VerticalCrop({
      config,
      log: cap.log,
      obs: () => obs,
      linked: (profileId) => obsLocal.isMarked(profileId, 'vertical'),
      obsSends: (profileId) => obsLocal.isPublishing(profileId, 'vertical'),
      routed: () => false,
      slugOf: () => null,
      feed: (profileId, feed) => media.feed(profileId, feed),
      readUrl: (profileId) => media.readUrl(profileId, 'landscape'),
    });
    const routeAuth: RouteAuth = { routeKey: (profileId, feed) => crop.routeKey(profileId, feed), obsPublished: (profileId, feed) => crop.obsPublished(profileId, feed) };
    media = createMediaServer({ config, bus, log: cap.log, repos, routeAuth, obsLocal }, { probe: null, pollIntervalMs: 200 });
    bus.on('feed', () => crop.check());
    await obsLocal.load();
    await media.start();
    await obsLocal.sync();
    obsLocal.mark(P, ['landscape', 'vertical']);
    crop.start();
  }, 60_000);

  afterAll(async () => {
    for (const s of senders) s.kill('SIGKILL');
    await crop?.stop();
    await media?.stop();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('nothing to make it from yet: it waits for the landscape input', () => {
    expect(crop.status()).toEqual({ state: 'waiting', message: WAITING_FOR_LANDSCAPE });
    expect(media.feed(P, 'vertical').online).toBe(false);
  });

  it('CTD OBS sends 1280x720 landscape: the vertical input comes online by itself, 720x1280 H.264 with the sound', async () => {
    obsSends('landscape', '1280x720');
    await waitFor(() => media.feed(P, 'landscape').online, 30_000, 'the landscape input');
    await waitFor(() => media.feed(P, 'vertical').online, 30_000, 'the vertical input made by Relay');
    expect(crop.status()).toEqual({ state: 'running', message: null });
    expect(crop.makes(P, 'vertical')).toBe(true);
    expect(obsLocal.isPublishing(P, 'vertical')).toBe(false); // not CTD OBS: Relay
    expect(await streamsWith(media.readUrl(P, 'vertical'), 'h264 720x1280')).toEqual(['aac', 'h264 720x1280']);
    expect(await streamsWith(media.readUrl(P, 'landscape'), 'h264 1280x720')).toEqual(['aac', 'h264 1280x720']);
    // Made at a fixed rate, and that is the rate it declares (not one guessed from the landscape's first second).
    expect(await declaredRate(media.readUrl(P, 'vertical'))).toBe('30/1');
    // …and at its full bitrate. An encode that took the landscape for 1,000 fps (its short look at
    // the input often ends before the first keyframe) spread 4,000 kbit/s over those and sent 170.
    expect(await videoKbps(media.readUrl(P, 'vertical'))).toBeGreaterThan(VERTICAL_CROP_KBPS * 0.7);
    // Every picture in one piece. In slices (what `-tune zerolatency` does by itself) each picture waits for the
    // slowest of them, and on a busy server the encode falls behind until the media server cuts it off.
    expect(await slicesPerPicture(media.readUrl(P, 'vertical'))).toBe(1);
  }, 90_000);

  it('CTD OBS sends vertical itself: it takes the input, Relay’s picture stops in that auth call and does not come back', async () => {
    const before = cap.text().split('Relay makes the vertical input from landscape').length - 1;
    obsSends('vertical', '360x640');
    await waitFor(() => obsLocal.isPublishing(P, 'vertical'), 30_000, 'CTD OBS on the vertical input');
    await waitFor(() => !crop.makes(P, 'vertical'), 5000, 'Relay’s picture to stand down');
    // /healthz still says "canvas off" for a moment: Relay waits, it does not take the input back.
    await new Promise((r) => setTimeout(r, 5000));
    expect(crop.status()).toEqual({ state: 'waiting', message: WAITING_FOR_OBS });
    expect(obsLocal.isPublishing(P, 'vertical')).toBe(true);
    expect(await streamsWith(media.readUrl(P, 'vertical'), 'h264 360x640')).toEqual(['aac', 'h264 360x640']); // CTD OBS's own picture
    expect(cap.text().split('Relay makes the vertical input from landscape').length - 1).toBe(before); // never started again
    obs.health = { renderer: 'software', verticalCanvas: true };
    crop.check();
    expect(crop.status()).toBeNull();
  }, 90_000);

  it('CTD OBS stops its vertical output and the canvas is off again: Relay’s picture returns', async () => {
    senders.at(-1)!.kill('SIGKILL');
    await waitFor(() => !media.feed(P, 'vertical').online, 30_000, 'the vertical input to go offline');
    expect(crop.makes(P, 'vertical')).toBe(false); // the canvas still reads on
    obs.health = { renderer: 'software', verticalCanvas: false };
    crop.check();
    await waitFor(() => media.feed(P, 'vertical').online && crop.makes(P, 'vertical'), 30_000, 'the vertical input made by Relay again');
    expect(await streamsWith(media.readUrl(P, 'vertical'), 'h264 720x1280')).toEqual(['aac', 'h264 720x1280']);
    expect(await videoKbps(media.readUrl(P, 'vertical'))).toBeGreaterThan(VERTICAL_CROP_KBPS * 0.7); // every start, not only the first
  }, 90_000);

  it('"canvas off" while CTD OBS’s old vertical output is still on the input: Relay takes it at once and the old connection is dropped', async () => {
    // Both canvases on again: CTD OBS sends vertical itself and says so.
    const obsVertical = obsSends('vertical', '360x640');
    await waitFor(() => obsLocal.isPublishing(P, 'vertical') && !crop.makes(P, 'vertical'), 30_000, 'CTD OBS on the vertical input');
    obs.health = { renderer: 'software', verticalCanvas: true };
    crop.check();
    expect(crop.status()).toBeNull();
    expect(await streamsWith(media.readUrl(P, 'vertical'), 'h264 360x640')).toEqual(['aac', 'h264 360x640']);
    // Switched off: the report comes at once; its output would take a while to close (here it never closes by itself).
    const t0 = Date.now();
    obs.health = { renderer: 'software', verticalCanvas: false };
    crop.check();
    await waitFor(() => crop.makes(P, 'vertical') && !obsLocal.isPublishing(P, 'vertical'), 15_000, 'Relay’s picture on the vertical input');
    await waitFor(() => obsVertical.exitCode !== null || obsVertical.signalCode !== null, 15_000, 'the old connection to be dropped by the media server');
    expect(await streamsWith(media.readUrl(P, 'vertical'), 'h264 720x1280')).toEqual(['aac', 'h264 720x1280']); // Relay's picture, not CTD OBS's 360x640
    expect(await videoKbps(media.readUrl(P, 'vertical'))).toBeGreaterThan(VERTICAL_CROP_KBPS * 0.7);
    expect(crop.status()).toEqual({ state: 'running', message: null });
    expect(Date.now() - t0).toBeLessThan(30_000);
    // And it stays Relay's: nothing takes turns.
    const since = media.feed(P, 'vertical').since;
    await new Promise((r) => setTimeout(r, 4000));
    expect(media.feed(P, 'vertical').since).toBe(since);
    expect(crop.makes(P, 'vertical')).toBe(true);
  }, 120_000);

  it('the landscape input goes offline: Relay’s picture ends with it, and nothing secret was logged', async () => {
    senders[0]!.kill('SIGKILL');
    await waitFor(() => !media.feed(P, 'landscape').online, 30_000, 'the landscape input to go offline');
    await waitFor(() => !media.feed(P, 'vertical').online, 30_000, 'the vertical input to go offline');
    expect(crop.status()).toEqual({ state: 'waiting', message: WAITING_FOR_LANDSCAPE });
    const logged = cap.text();
    for (const s of secrets) expect(logged).not.toContain(s);
    expect(logged).not.toMatch(/[?&](key|pass)=(?!\[redacted\])/);
  }, 90_000);
});
