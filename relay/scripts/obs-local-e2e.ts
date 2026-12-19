// CTD OBS on the server, end to end (docs/SRT.md → CTD OBS on the server), with a real MediaMTX and
// FFmpeg through Relay's own MediaServer, auth hook, SRT encryption, guest feeds and push supervisor:
//
//   FFmpeg "camera" ──SRT (passphrase)──▶ guest feed ──loopback RTSP──▶ FFmpeg stand-in "OBS"
//        ──loopback SRT, its own key──▶ the profile's landscape input ──push (copy)──▶ RTMP "platform"
//
//   - the URLs come from the real API builder (buildObsLocalMedia), as GET /api/v1/obs/local/media gives them
//   - the auth matrix on the real binaries: no read over SRT, wrong path's password, an input it feeds, an unmarked input,
//     the RTSP listener not reachable off loopback, the profile's own key still works
//   - the input shows as fed by CTD OBS (server) and publishing, and takes no SRTLA group
//   - the delay CTD OBS adds: camera → platform through the OBS hop vs the camera straight into the
//     input (publisher stamps frame N on the wall clock, the platform reads N back from the picture)
//
//   npm run setup-tools && npx tsx scripts/obs-local-e2e.ts      (OBS_LOCAL_E2E_MEASURE_SEC=12 to measure longer)

import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import type { ObsLocalMedia } from '../shared/obs-local.js';
import { srtUrl } from '../shared/srt.js';
import { DEFAULT_PROFILE_ID, type FeedState } from '../shared/types.js';
import { buildObsLocalMedia } from '../server/src/api/obs-local-media.js';
import { bindGuestFeeds } from '../server/src/api/guest-feeds.js';
import { loadConfig } from '../server/src/config.js';
import { openDatabase } from '../server/src/db/database.js';
import { createGuestFeedsRepo } from '../server/src/db/guest-feeds-repo.js';
import { createRepos } from '../server/src/db/repos.js';
import { EventBus, type PushEvent } from '../server/src/events.js';
import { createPushSupervisor } from '../server/src/media/ffmpeg-supervisor.js';
import { DEFAULT_GUEST_LIMITS, GuestFeeds } from '../server/src/media/guest-feeds.js';
import { createMediaServer, udpPortFree } from '../server/src/media/mediamtx.js';
import { bindObsLocal, OBS_LOCAL_SECRET_SCOPE, ObsLocal } from '../server/src/media/obs-local.js';
import { bindSrtEncryption, SRT_SECRET_SCOPE, SrtEncryption } from '../server/src/media/srt-encryption.js';
import { createSecretBox } from '../server/src/security/secretbox.js';
import type { AppServices } from '../server/src/services.js';

type Proc = ChildProcess & { tail: string[] };
const children = new Set<ChildProcess>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

async function freeUdpPort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const p = 20_000 + Math.floor(Math.random() * 20_000);
    if (await udpPortFree(p)) return p;
  }
  throw new Error('no free UDP port');
}

function ffmpeg(bin: string, args: string[], onLine?: (line: string) => void): Proc {
  const child = spawn(bin, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }) as Proc;
  child.tail = [];
  child.stderr?.setEncoding('utf8');
  let buf = '';
  child.stderr?.on('data', (d: string) => {
    buf += d;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const l of lines) {
      if (!l || l.includes('SRT.in: @')) continue;
      onLine?.(l);
      child.tail.push(l);
    }
    child.tail.splice(0, Math.max(0, child.tail.length - 30));
  });
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

function exitCode(child: ChildProcess, timeoutMs: number): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function until(check: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs / 1000} s waiting for ${what}`);
    await sleep(100);
  }
}

async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  process.stdout.write(`- ${name} ... `);
  try {
    const result = await fn();
    console.log(`ok (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return result;
  } catch (err) {
    console.log('FAILED');
    throw err;
  }
}

/** Camera stand-in: frame N drawn as 16 black/white bands (bit i in band i); stamps when N leaves the filter graph. */
function counterCamera(bin: string, url: string, sent: Map<number, number>): Proc {
  return ffmpeg(
    bin,
    [
      '-loglevel', 'info', '-re',
      '-f', 'lavfi', '-i', "nullsrc=size=640x360:rate=30,format=gray,geq=lum='255*mod(floor(N/pow(2,floor(X*16/W))),2)',format=yuv420p",
      '-f', 'lavfi', '-i', 'sine=frequency=700',
      '-vf', 'showinfo',
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-bf', '0', '-g', '30', '-b:v', '2000k',
      '-c:a', 'aac', '-b:a', '128k',
      '-muxdelay', '0', '-muxpreload', '0', '-pkt_size', '1316', '-f', 'mpegts', url,
    ],
    (line) => {
      const m = /\bn:\s*(\d+)\s/.exec(line);
      if (m && line.includes('pts_time')) sent.set(Number(m[1]), Date.now());
    },
  );
}

/**
 * OBS stand-in: reads the "CTD Relay Feed" (loopback RTSP) and publishes its canvas to the loopback SRT
 * output. `encode`: decode + x264 zerolatency again, like OBS compositing a scene; else copy (transport only).
 */
function obsStandIn(bin: string, readUrl: string, outputUrl: string, encode: boolean): Proc {
  const video = encode ? ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-bf', '0', '-g', '30', '-b:v', '2500k'] : ['-c:v', 'copy'];
  return ffmpeg(bin, [
    '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay', '-rtsp_transport', 'tcp', '-i', readUrl,
    ...video, '-c:a', encode ? 'aac' : 'copy',
    '-muxdelay', '0', '-muxpreload', '0', '-pkt_size', '1316', '-f', 'mpegts', outputUrl,
  ]);
}

/** The RTMP "platform": listens, decodes each frame number and stamps its arrival. */
function platformReader(bin: string, url: string, seconds: number): Promise<Map<number, number>> {
  const arrived = new Map<number, number>();
  const child = spawn(
    bin,
    ['-hide_banner', '-nostdin', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay', '-listen', '1', '-i', url, '-t', String(seconds), '-an', '-vf', 'scale=16:1:flags=area,format=gray', '-f', 'rawvideo', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
  );
  children.add(child);
  let pending = Buffer.alloc(0);
  child.stdout!.on('data', (d: Buffer) => {
    const at = Date.now();
    pending = Buffer.concat([pending, d]);
    while (pending.length >= 16) {
      let n = 0;
      for (let i = 0; i < 16; i++) if (pending[i]! > 127) n += 2 ** i;
      if (!arrived.has(n)) arrived.set(n, at);
      pending = pending.subarray(16);
    }
  });
  return exitCode(child, (seconds + 40) * 1000).then(() => {
    children.delete(child);
    return arrived;
  });
}

function delays(sent: Map<number, number>, arrived: Map<number, number>): number[] {
  const out: { n: number; d: number }[] = [];
  for (const [n, at] of arrived) {
    const s = sent.get(n);
    if (s !== undefined) out.push({ n, d: at - s });
  }
  out.sort((a, b) => a.n - b.n);
  return out.slice(30).map((x) => x.d);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? NaN;
}

function stats(late: number[]): string {
  const sorted = [...late].sort((a, b) => a - b);
  if (sorted.length === 0) return 'no frames';
  const q = (f: number) => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))]!;
  return `median ${q(0.5).toFixed(0)} ms, p10 ${q(0.1).toFixed(0)} ms, p90 ${q(0.9).toFixed(0)} ms (${sorted.length} frames)`;
}

/** A non-loopback IPv4 address of this machine, if it has one (to show RTSP is not reachable there). */
function lanAddress(): string | null {
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return null;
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

async function run(): Promise<void> {
  const [rtmpPort, apiPort, hlsPort, platformPort, rtspPort] = await Promise.all([freePort(), freePort(), freePort(), freePort(), freePort()]);
  const srtPort = await freeUdpPort();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ctd-obs-local-'));
  const config = loadConfig({
    DATA_DIR: dataDir,
    RTMP_PORT: String(rtmpPort),
    SRT_PORT: String(srtPort),
    SRTLA_PORT: '0',
    OBS_LOCAL_RTSP_PORT: String(rtspPort),
    MEDIAMTX_API_PORT: String(apiPort),
    MEDIAMTX_HLS_PORT: String(hlsPort),
    MEDIAMTX_BIN: process.env.MEDIAMTX_BIN,
    FFMPEG_BIN: process.env.FFMPEG_BIN,
    TLS_MODE: 'off',
  });
  for (const bin of [config.mediamtxBin, config.ffmpegBin]) {
    if (!existsSync(bin)) throw new Error(`${bin} not found; run \`npm run setup-tools\` first`);
  }
  const ff = config.ffmpegBin;
  const log = pino({ level: process.env.OBS_LOCAL_E2E_LOG ?? 'warn' });
  const bus = new EventBus();
  const db = openDatabase(':memory:');
  const repos = createRepos(db, createSecretBox(crypto.randomBytes(32)));
  const guests = new GuestFeeds({ repo: createGuestFeedsRepo(db), secrets: repos.secrets, bus, log, limits: { ...DEFAULT_GUEST_LIMITS } });
  const srtEncryption = new SrtEncryption({ secrets: repos.secrets.scoped(SRT_SECRET_SCOPE), settings: repos.settings, log, existingInstall: async () => false });
  // Server mode on (in Relay that is R1's word: obsOf(services).status()), CTD OBS running the default profile.
  const obsLocal = new ObsLocal({ secrets: repos.secrets.scoped(OBS_LOCAL_SECRET_SCOPE), settings: repos.settings, log, server: () => ({ enabled: true, profileId: DEFAULT_PROFILE_ID }) });
  const media = createMediaServer({ config, bus, log: log.child({ mod: 'mediamtx' }), repos, guests, srtEncryption, obsLocal });
  const pushes = createPushSupervisor({ config, bus, log: log.child({ mod: 'ffmpeg' }), media, repos });
  // What the API route builds from: the same pieces main.ts binds to the services.
  const services = { repos, media, config } as unknown as AppServices;
  bindGuestFeeds(services, guests);
  bindSrtEncryption(services, srtEncryption);
  bindObsLocal(services, obsLocal);
  const measureSec = Number(process.env.OBS_LOCAL_E2E_MEASURE_SEC ?? 8);
  const landscapeOnline = () => media.feed(DEFAULT_PROFILE_ID, 'landscape').online;
  const results: string[] = [];
  const medians: Record<string, number> = {};

  try {
    console.log(`MediaMTX ${config.mediamtxBin}\nFFmpeg   ${config.ffmpegBin}\nRTMP :${rtmpPort}, SRT :${srtPort}/udp, RTSP 127.0.0.1:${rtspPort}, data ${dataDir}\n`);
    await step('start MediaServer: SRT encrypted, loopback RTSP for CTD OBS (server)', async () => {
      await media.start();
      if (!media.srtStatus?.()?.encrypted) throw new Error('SRT encryption is not on');
      const r = obsLocal.rtsp();
      if (!r.enabled || r.port !== rtspPort) throw new Error(`RTSP: ${JSON.stringify(r)}`);
    });

    const cam = await guests.create(DEFAULT_PROFILE_ID, 'Camera');
    const camKey = (await guests.ingestKey(DEFAULT_PROFILE_ID, cam.slot))!;
    const passphrase = srtEncryption.passphrase();
    const camUrl = srtUrl('127.0.0.1', srtPort, 'publish', `guest/${cam.slot}`, camKey, 120, passphrase);
    const profileKeys = await media.ingestKeys(DEFAULT_PROFILE_ID);

    let m!: ObsLocalMedia;
    await step('mark landscape + vertical as fed by CTD OBS (server); the API gives RTSP feeds and SRT outputs', async () => {
      await obsLocal.setMarked(DEFAULT_PROFILE_ID, { landscape: true, vertical: true });
      m = buildObsLocalMedia(services, obsLocal, DEFAULT_PROFILE_ID)!;
      if (m.feeds.length !== 1 || m.feeds[0]!.slot !== cam.slot || !m.feeds[0]!.url?.startsWith(`rtsp://ctdobs:`)) throw new Error(`feeds: ${JSON.stringify(m.feeds.map((f) => f.path))}`);
      if (!m.outputs.landscape.url?.startsWith(`srt://127.0.0.1:${srtPort}?streamid=publish:live/landscape:key=`)) throw new Error('no landscape output');
      if (!m.outputs.landscape.url.includes(`&passphrase=${passphrase}`)) throw new Error('the loopback output lacks the passphrase MediaMTX requires');
      if (m.outputs.landscape.url.includes(profileKeys.landscape)) throw new Error("the output uses the profile's own key");
    });

    const camSent = new Map<number, number>();
    let camera!: Proc;
    await step('camera (FFmpeg, SRT + passphrase) → guest feed online', async () => {
      camera = counterCamera(ff, camUrl, camSent);
      await until(() => guests.feed(DEFAULT_PROFILE_ID, cam.slot)?.online === true, 30_000, 'guest online');
    });

    const feedUrl = m.feeds[0]!.url!;
    await step('reads: RTSP works; refused over SRT with the same password, with a wrong path, an input it feeds, no password, off loopback', async () => {
      const rtspRead = async (url: string) => (await exitCode(ffmpeg(ff, ['-loglevel', 'error', '-rtsp_transport', 'tcp', '-i', url, '-t', '1', '-f', 'null', '-']), 20_000)) === 0;
      if (!(await rtspRead(feedUrl))) throw new Error('the right password was refused');
      // There is no read over SRT for it: over SRT a loopback address proves nothing (srtla_rec), so
      // the path's password as the streamid key is refused, passphrase and all.
      const readPassword = obsLocal.readPassword(`guest/${cam.slot}`)!;
      const overSrt = ffmpeg(ff, ['-loglevel', 'error', '-i', srtUrl('127.0.0.1', srtPort, 'read', `guest/${cam.slot}`, readPassword, 20, passphrase), '-t', '1', '-f', 'null', '-']);
      if ((await exitCode(overSrt, 20_000)) === 0) throw new Error('an SRT read with the RTSP read password was accepted');
      const password = /ctdobs:([^@]+)@/.exec(feedUrl)![1]!;
      const own = `rtsp://ctdobs:${encodeURIComponent(obsLocal.readPassword('live/landscape')!)}@127.0.0.1:${rtspPort}/live/landscape`;
      for (const [what, url] of [
        ["another path's password", `rtsp://ctdobs:${password}@127.0.0.1:${rtspPort}/live/landscape`],
        ['an input it feeds itself (no loop)', own],
        ['no credentials', `rtsp://127.0.0.1:${rtspPort}/guest/${cam.slot}`],
        ['the internal reader name', feedUrl.replace('ctdobs:', 'internal:')],
      ] as const) {
        if (await rtspRead(url)) throw new Error(`accepted: ${what}`);
      }
      const lan = lanAddress();
      if (lan && (await tcpConnects(lan, rtspPort))) throw new Error(`RTSP answers on ${lan}`);
    });

    await step('SRT publish refused: the local key on an unmarked input; the profile key still works', async () => {
      await obsLocal.setMarked(DEFAULT_PROFILE_ID, { vertical: false });
      const stale = m.outputs.vertical.url!;
      const bad = ffmpeg(ff, ['-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '3', '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-f', 'mpegts', stale]);
      if ((await exitCode(bad, 20_000)) === 0 || media.feed(DEFAULT_PROFILE_ID, 'vertical').online) throw new Error('the unmarked input took the local key');
      const ok = ffmpeg(ff, ['-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-f', 'flv', `rtmp://127.0.0.1:${rtmpPort}/live/vertical?key=${profileKeys.vertical}`]);
      await until(() => media.feed(DEFAULT_PROFILE_ID, 'vertical').online, 20_000, 'vertical online with the profile key');
      ok.kill('SIGKILL');
      if (obsLocal.isPublishing(DEFAULT_PROFILE_ID, 'vertical')) throw new Error('the profile key counted as CTD OBS');
      await obsLocal.setMarked(DEFAULT_PROFILE_ID, { vertical: true });
    });

    let obs!: Proc;
    await step('"OBS" reads the feed over loopback RTSP and publishes to the loopback SRT output → input online, fed by CTD OBS (server)', async () => {
      obs = obsStandIn(ff, feedUrl, m.outputs.landscape.url!, false);
      await Promise.race([
        until(() => landscapeOnline() && obsLocal.isPublishing(DEFAULT_PROFILE_ID, 'landscape'), 30_000, 'landscape online from OBS'),
        exitCode(obs, 30_000).then((c) => {
          throw new Error(`OBS stand-in exited (${c}): ${obs.tail.slice(-3).join(' | ')}`);
        }),
      ]);
      const s = obsLocal.inputs(DEFAULT_PROFILE_ID).inputs.landscape;
      if (s.fedBy !== 'ctd-obs-server' || !s.publishing || !s.since) throw new Error(JSON.stringify(s));
      const f: FeedState = media.feed(DEFAULT_PROFILE_ID, 'landscape');
      console.log(`\n  input: ${f.video?.codec} ${f.video?.width}x${f.video?.height}, audio ${f.audio?.codec ?? 'none'}`);
      if (f.video?.codec !== 'h264') throw new Error('codec guard: expected h264');
    });

    await step("Relay's restream (push supervisor, copy) of the OBS-fed input reaches an RTMP \"platform\"", async () => {
      const dest = repos.destinations.create({ profileId: DEFAULT_PROFILE_ID, platform: 'custom', accountId: null, name: 'Test platform', feed: 'landscape', enabled: true, options: {}, ingestUrl: null }).id;
      const platformUrl = `rtmp://127.0.0.1:${platformPort}/app/testkey`;
      const arrivedP = platformReader(ff, platformUrl, measureSec);
      await sleep(1000);
      const running = new Promise<PushEvent>((resolve) => {
        const off = bus.on('push', (e: PushEvent) => {
          if (e.id === dest && e.status === 'running') {
            off();
            resolve(e);
          }
        });
      });
      pushes.start(dest, { url: platformUrl, mode: 'copy', feeds: ['landscape'] });
      await Promise.race([running, sleep(30_000).then(() => Promise.reject(new Error('push never ran')))]);
      const arrived = await arrivedP;
      await pushes.stopAll();
      const d = delays(camSent, arrived);
      if (d.length < 30) throw new Error(`the platform decoded only ${d.length} frames`);
      results.push(`camera → guest → loopback RTSP → OBS (copy) → loopback SRT → input → push → platform: ${stats(d)}`);
      medians.viaObsCopy = median(d);
    });

    // Re-encoding like OBS compositing a scene (decode + x264 zerolatency).
    obs.kill('SIGKILL');
    await until(() => !landscapeOnline(), 15_000, 'landscape offline');
    if (obsLocal.isPublishing(DEFAULT_PROFILE_ID, 'landscape')) throw new Error('publishing state not cleared when the input went offline');

    const measure = async (name: string, start: () => Proc[], key: string) => {
      await step(`measure ${name}`, async () => {
        const procs = start();
        await until(landscapeOnline, 30_000, 'landscape online');
        await sleep(1500);
        const dest = repos.destinations.create({ profileId: DEFAULT_PROFILE_ID, platform: 'custom', accountId: null, name, feed: 'landscape', enabled: true, options: {}, ingestUrl: null }).id;
        const platformUrl = `rtmp://127.0.0.1:${platformPort}/app/${key}`;
        const arrivedP = platformReader(ff, platformUrl, measureSec);
        await sleep(1000);
        pushes.start(dest, { url: platformUrl, mode: 'copy', feeds: ['landscape'] });
        const arrived = await arrivedP;
        await pushes.stopAll();
        for (const p of procs) p.kill('SIGKILL');
        await until(() => !landscapeOnline(), 15_000, 'offline');
        const d = delays(camSent, arrived);
        if (d.length < 30) throw new Error(`only ${d.length} frames matched`);
        results.push(`${name}: ${stats(d)}`);
        medians[key] = median(d);
      });
    };
    await measure('camera → guest → OBS (re-encode, x264 zerolatency) → input → push → platform', () => [obsStandIn(ff, feedUrl, m.outputs.landscape.url!, true)], 'viaObsEncode');
    // Baseline: the camera straight into the profile input over SRT (no OBS hop).
    camera.kill('SIGKILL');
    await until(() => guests.feed(DEFAULT_PROFILE_ID, cam.slot)?.online !== true, 15_000, 'guest offline');
    camSent.clear();
    const direct = srtUrl('127.0.0.1', srtPort, 'publish', 'live/landscape', profileKeys.landscape, 120, passphrase);
    // An input marked as fed by CTD OBS (server) has one publisher: the profile's own key is refused
    // on it (no two publishers kicking each other off mid-show). Shown here, then unmarked for the baseline.
    await step("the profile's own key is refused on the input CTD OBS (server) feeds", async () => {
      const refused = counterCamera(ff, direct, new Map());
      await sleep(4000);
      refused.kill('SIGKILL');
      if (landscapeOnline()) throw new Error('a desktop publisher got into an input marked as fed by CTD OBS (server)');
      await obsLocal.setMarked(DEFAULT_PROFILE_ID, { landscape: false });
    });
    await measure('baseline: camera → input directly (SRT, no OBS) → push → platform', () => [counterCamera(ff, direct, camSent)], 'baseline');

    console.log('\nDelay per frame (platform arrival − camera send, same frame number), steady state, loopback:');
    for (const r of results) console.log(`  ${r}`);
    console.log(`\nAdded by the CTD OBS (server) hop (median vs baseline): copy ${(medians.viaObsCopy! - medians.baseline!).toFixed(0)} ms, re-encode ${(medians.viaObsEncode! - medians.baseline!).toFixed(0)} ms`);
    console.log('\nPASS');
  } finally {
    await pushes.stopAll().catch(() => {});
    await media.stop().catch(() => {});
    for (const c of children) c.kill('SIGKILL');
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
}

run().then(
  () => process.exit(0),
  (err) => {
    console.error(err instanceof Error ? err.stack : err);
    for (const c of children) c.kill('SIGKILL');
    process.exit(1);
  },
);
