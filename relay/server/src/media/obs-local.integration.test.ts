// The loopback RTSP listener of CTD OBS on the server, with a real MediaMTX and FFmpeg through
// Relay's own media server and auth hook (docs/SRT.md → CTD OBS on the server). What only the real
// binaries can show:
//
// - with server mode off nothing listens on the RTSP port, with the listener's settings in the config;
// - switching server mode on while a feed is in brings the listener up on 127.0.0.1 and nowhere
//   else, and the publisher that was there stays connected (MediaMTX is told `rtsp: true` alone);
// - `ctdobs` reads over RTSP with the path's password, and with nothing else: not a wrong one, not
//   over SRT with the same password, not an input of the profile CTD OBS runs;
// - switching it off closes the listener again, and the feed is still in;
// - no credential is in any line Relay logs of MediaMTX or of its own auth hook.
//
// Skipped when the tools aren't there: run `npm run setup-tools` (./tools) or set MEDIAMTX_BIN and
// FFMPEG_BIN.

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { srtUrl } from '../../../shared/srt.js';
import { DEFAULT_PROFILE_ID } from '../../../shared/types.js';
import type { AppConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { createSecretBox } from '../security/secretbox.js';
import type { MediaServer } from '../services.js';
import { freePort, waitFor } from '../studio/test-helpers.js';
import { createMediaServer, udpPortFree } from './mediamtx.js';
import { OBS_LOCAL_SECRET, OBS_LOCAL_SECRET_SCOPE, ObsLocal } from './obs-local.js';
import { captureLogger } from './test-helpers.js';

const exe = process.platform === 'win32' ? '.exe' : '';
const FFMPEG = process.env.FFMPEG_BIN || path.resolve('tools', `ffmpeg${exe}`);
const MEDIAMTX = process.env.MEDIAMTX_BIN || path.resolve('tools', `mediamtx${exe}`);
const available = existsSync(FFMPEG) && existsSync(MEDIAMTX);

/** The profile CTD OBS "runs" in this test: not the default one, so the default profile's input is a feed it may read. */
const RUN_PROFILE = 'the-profile-ctd-obs-runs';

async function freeUdpPort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const p = 20_000 + Math.floor(Math.random() * 20_000);
    if (await udpPortFree(p)) return p;
  }
  throw new Error('no free UDP port');
}

/** `ffmpeg -i <url> -t 1 -f null -`: what a reader does. Resolves with the exit code (0: it got video). */
function read(args: string[], url: string, timeoutMs = 20_000): Promise<number> {
  return new Promise((resolve) => {
    execFile(FFMPEG, ['-hide_banner', '-loglevel', 'error', ...args, '-i', url, '-t', '1', '-c', 'copy', '-f', 'null', '-'], { timeout: timeoutMs, windowsHide: true }, (err) =>
      resolve(err ? ((err as { code?: number }).code ?? 1) : 0),
    );
  });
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

/** MediaMTX applies a setting a moment after it has answered: ask until the port is as expected. */
async function listening(port: number, expected: boolean, ms = 5000): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    const is = await tcpConnects('127.0.0.1', port);
    if (is === expected || Date.now() > until) return is;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** This machine's addresses that are not loopback (none in some sandboxes). */
function otherAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}

describe.skipIf(!available)('CTD OBS on the server: the loopback RTSP listener with a real MediaMTX and FFmpeg', () => {
  let tmp: string;
  let media: MediaServer;
  let obsLocal: ObsLocal;
  let publisher: ChildProcess;
  let rtspPort: number;
  let rtmpPort: number;
  let srtPort: number;
  let on = false;
  const cap = captureLogger();
  let secretOf: () => Promise<string | null>;
  const rtsp = (p: string, password: string, user = 'ctdobs') => `rtsp://${user}:${password}@127.0.0.1:${rtspPort}/${p}`;

  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ctd-obs-rtsp-'));
    const apiPort = await freePort();
    rtmpPort = await freePort();
    rtspPort = await freePort();
    srtPort = await freeUdpPort();
    const config = { dataDir: tmp, rtmpPort, srtPort, srtlaPort: 0, mediamtxApiPort: apiPort, mediamtxBin: MEDIAMTX, ffmpegBin: FFMPEG, obsLocalRtspPort: rtspPort } as AppConfig;
    const repos = createRepos(openDatabase(':memory:'), createSecretBox(crypto.randomBytes(32)));
    secretOf = () => repos.secrets.scoped(OBS_LOCAL_SECRET_SCOPE).get(OBS_LOCAL_SECRET);
    obsLocal = new ObsLocal({ secrets: repos.secrets.scoped(OBS_LOCAL_SECRET_SCOPE), settings: repos.settings, log: cap.log, server: () => ({ enabled: on, profileId: RUN_PROFILE }) });
    media = createMediaServer({ config, bus: new EventBus(), log: cap.log, repos, obsLocal }, { probe: null, pollIntervalMs: 200 });
    await media.start();
    // A desktop OBS, as ever: RTMP with the profile's own key.
    const key = await media.streamKeyField(DEFAULT_PROFILE_ID, 'landscape');
    publisher = spawn(
      FFMPEG,
      ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '15', '-f', 'flv', `rtmp://127.0.0.1:${rtmpPort}/${media.appName}/${key}`],
      { stdio: 'ignore', windowsHide: true },
    );
    await waitFor(() => media.feed(DEFAULT_PROFILE_ID, 'landscape').online, 30_000, 'the feed to come online');
  }, 60_000);

  afterAll(async () => {
    publisher?.kill('SIGKILL');
    await media?.stop();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('server mode off: nothing listens on the RTSP port, no secret exists, and the feed is in as ever', async () => {
    expect(await tcpConnects('127.0.0.1', rtspPort)).toBe(false);
    expect(await secretOf()).toBeNull();
    expect(obsLocal.rtsp().enabled).toBe(false);
    const yml = await fs.readFile(path.join(tmp, 'mediamtx', 'mediamtx.yml'), 'utf8');
    expect(yml.split('\n')).toContain('rtsp: false');
    expect(media.feed(DEFAULT_PROFILE_ID, 'landscape').online).toBe(true);
  });

  it('switched on while the feed is in: the listener comes up on 127.0.0.1 only, and the publisher stays connected', async () => {
    const since = media.feed(DEFAULT_PROFILE_ID, 'landscape').since;
    on = true;
    await obsLocal.sync();
    expect(obsLocal.rtsp()).toEqual({ enabled: true, port: rtspPort, reason: null });
    expect(await listening(rtspPort, true)).toBe(true);
    for (const address of otherAddresses()) expect(await tcpConnects(address, rtspPort), `RTSP answers on ${address}`).toBe(false);
    // MediaMTX was told `rtsp: true` alone: the publisher that was there is the one still there.
    await new Promise((r) => setTimeout(r, 1500));
    expect(publisher.exitCode).toBeNull();
    const feed = media.feed(DEFAULT_PROFILE_ID, 'landscape');
    expect(feed.online).toBe(true);
    expect(feed.since).toBe(since);
  });

  it('`ctdobs` reads with the path’s password over RTSP, and with nothing else', async () => {
    const password = obsLocal.readPassword('live/landscape')!;
    expect(password).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const tcp = ['-rtsp_transport', 'tcp'];
    expect(await read(tcp, rtsp('live/landscape', password))).toBe(0);
    expect(await read(tcp, rtsp('live/landscape', `${password}x`))).not.toBe(0);
    expect(await read(tcp, rtsp('live/landscape', obsLocal.readPassword('live/vertical')!))).not.toBe(0); // another path's password
    expect(await read(tcp, rtsp('live/landscape', password, 'internal'))).not.toBe(0);
    expect(await read(tcp, `rtsp://127.0.0.1:${rtspPort}/live/landscape`)).not.toBe(0);
    // Not over SRT with the same password as the streamid key (there is no read over SRT for it)…
    expect(await read([], srtUrl('127.0.0.1', srtPort, 'read', 'live/landscape', password, 120, null))).not.toBe(0);
    // …and not over RTMP as a user.
    expect(await read([], `rtmp://127.0.0.1:${rtmpPort}/live/landscape?user=ctdobs&pass=${password}`)).not.toBe(0);
  }, 120_000);

  it('never an input of the profile CTD OBS runs: its own outputs are refused, marked or not (no loop)', async () => {
    const password = obsLocal.readPassword('live/landscape')!;
    // The same path stops being readable the moment it is one of the outputs of the profile it runs.
    const media2 = media as unknown as { authorize(req: Record<string, unknown>): boolean };
    const ask = () => media2.authorize({ user: 'ctdobs', password, ip: '127.0.0.1', action: 'read', path: 'live/landscape', protocol: 'rtsp', id: null, query: '' });
    expect(ask()).toBe(true);
    obsLocal.mark(DEFAULT_PROFILE_ID, ['landscape']);
    expect(ask()).toBe(false);
    expect(await read(['-rtsp_transport', 'tcp'], rtsp('live/landscape', password))).not.toBe(0);
    await obsLocal.setMarked(DEFAULT_PROFILE_ID, { landscape: false });
    expect(ask()).toBe(true);
  }, 60_000);

  it('switched off: the listener is gone again, the feed is still in, and no credential was ever logged', async () => {
    const password = obsLocal.readPassword('live/landscape')!;
    const secret = (await secretOf())!;
    const since = media.feed(DEFAULT_PROFILE_ID, 'landscape').since;
    on = false;
    await obsLocal.sync();
    expect(await listening(rtspPort, false)).toBe(false);
    expect(obsLocal.rtsp().enabled).toBe(false);
    expect(obsLocal.readPassword('live/landscape')).toBeNull();
    const feed = media.feed(DEFAULT_PROFILE_ID, 'landscape');
    expect(feed.online).toBe(true);
    expect(feed.since).toBe(since);

    const text = cap.text();
    expect(text).toContain('mediamtx:'); // MediaMTX's own lines are in there
    expect(text).toMatch(/\[RTSP\]/);
    for (const s of [password, secret, Buffer.from(`ctdobs:${password}`).toString('base64'), encodeURIComponent(password)]) expect(text).not.toContain(s);
    expect(text).not.toMatch(/ctdobs:[^"\s]/); // no `user:password` of the reader in any form
  }, 60_000);
});
