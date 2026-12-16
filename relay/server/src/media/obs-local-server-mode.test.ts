// OFF MEANS INERT, for CTD OBS on the server's media (docs/SRT.md → CTD OBS on the server): whether
// server mode is on is R1's to say (studio/obs.ts), and the media server follows it. These tests
// run R1's own service (createObs through startTestObs, with its Settings toggle) wired to ObsLocal
// and the media server exactly as main.ts wires them, and look at what MediaMTX is started with
// and told: with CTD OBS off there is no RTSP listener, no `ctdobs` user the auth hook lets in, no
// secret; switched on while Relay runs, the listener comes up with `rtsp: true` alone, so MediaMTX
// is never restarted and no feed is touched.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { createSecretBox } from '../security/secretbox.js';
import type { MediaMtxAuthRequest, MediaServer } from '../services.js';
import { bindObs, obsOf } from '../studio/obs.js';
import { startTestObs, type TestObs } from '../studio/obs-test-helpers.js';
import { freePort } from '../studio/test-helpers.js';
import { buildMediaMtxConfig } from './mediamtx-config.js';
import { createMediaServer } from './mediamtx.js';
import { OBS_LOCAL_SECRET, OBS_LOCAL_SECRET_SCOPE, ObsLocal, RTSP_OFF_WITH_SERVER_MODE } from './obs-local.js';
import { captureLogger, fakeSpawn, flush } from './test-helpers.js';

let tmp: string;
let cleanup: (() => Promise<void>)[] = [];

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ctd-obs-local-mode-'));
  cleanup = [];
});

afterEach(async () => {
  for (const fn of cleanup.reverse()) await fn().catch(() => {});
  await fs.rm(tmp, { recursive: true, force: true });
});

interface Rig {
  media: MediaServer;
  obsLocal: ObsLocal;
  test: TestObs;
  patches: { url: string; body: unknown }[];
  kicks: string[];
  spawns: () => number;
  yml: () => Promise<string>;
  secretStored: () => Promise<string | null>;
  log: () => string;
  /** What the auth hook says to a request (the real hook, through the media server). */
  allowed: (o: Partial<MediaMtxAuthRequest>) => boolean;
}

async function rig(opts: { on: boolean; rtspPort?: number; portFree?: boolean | (() => boolean); patchFails?: boolean; /** The patch is applied but its answer is lost (the request throws). */ patchAnswerLost?: boolean; forced?: boolean }): Promise<Rig> {
  const bin = path.join(tmp, 'bin', 'mediamtx');
  await fs.mkdir(path.dirname(bin), { recursive: true });
  await fs.writeFile(bin, '');
  await fs.chmod(bin, 0o755);
  const config = { dataDir: tmp, rtmpPort: 1935, srtPort: 8890, mediamtxApiPort: 9997, mediamtxBin: bin, srtlaPort: 0, obsLocalRtspPort: opts.rtspPort ?? 8554 } as AppConfig;
  const db = openDatabase(':memory:');
  const repos = createRepos(db, createSecretBox(crypto.randomBytes(32)));
  const cap = captureLogger();
  const services = {}; // what main.ts binds R1's service to
  // As in main.ts: server mode and the profile come from R1's service, asked at every call.
  const obsLocal = new ObsLocal({
    secrets: repos.secrets.scoped(OBS_LOCAL_SECRET_SCOPE),
    settings: repos.settings,
    log: cap.log,
    server: () => {
      const status = obsOf(services)?.status();
      return status ? { enabled: status.enabled, profileId: status.profileId } : null;
    },
  });
  const patches: Rig['patches'] = [];
  const kicks: string[] = [];
  /** What the fake MediaMTX runs with, as GET /v3/config/global/get says it. */
  const applied: Record<string, unknown> = {};
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      patches.push({ url: String(url), body: JSON.parse(String(init.body)) });
      if (opts.patchAnswerLost) {
        Object.assign(applied, JSON.parse(String(init.body)));
        throw new TypeError('fetch failed');
      }
      return new Response('', { status: opts.patchFails ? 500 : 200 });
    }
    if (String(url).endsWith('/config/global/get')) return new Response(JSON.stringify(applied));
    if (init?.method === 'POST') {
      kicks.push(String(url));
      return new Response('', { status: 200 });
    }
    return new Response(JSON.stringify({ items: [] }));
  }) as unknown as typeof fetch;
  const sp = fakeSpawn();
  const media = createMediaServer(
    { config, bus: new EventBus(), log: cap.log, repos, obsLocal },
    { spawn: sp.spawn, fetch: fetchImpl, readyTimeoutMs: 0, pollIntervalMs: 10_000, udpPortFree: async () => true, tcpPortFree: async () => (typeof opts.portFree === 'function' ? opts.portFree() : (opts.portFree ?? true)), probe: null },
  );
  const test = await startTestObs({ dataDir: tmp, webPort: await freePort(), users: () => [], on: opts.on, ...(opts.forced ? {} : { settings: repos.settings }) });
  bindObs(services, test.obs);
  cleanup.push(() => test.obs.stop(), () => media.stop());
  await media.start();
  return {
    media,
    obsLocal,
    test,
    patches,
    kicks,
    spawns: () => sp.calls.length,
    yml: () => fs.readFile(path.join(tmp, 'mediamtx', 'mediamtx.yml'), 'utf8'),
    secretStored: () => repos.secrets.scoped(OBS_LOCAL_SECRET_SCOPE).get(OBS_LOCAL_SECRET),
    log: () => cap.text(),
    allowed: (o) => media.authorize({ user: '', password: '', ip: '127.0.0.1', action: 'read', path: 'live/landscape', protocol: 'rtsp', id: null, query: '', ...o }),
  };
}

describe('CTD OBS off: nothing of the loopback media exists', () => {
  it('MediaMTX is started with `rtsp: false`, no secret is stored, and nobody is let in as `ctdobs`', async () => {
    const r = await rig({ on: false });
    const lines = (await r.yml()).split('\n');
    expect(lines).toContain('rtsp: false');
    expect(lines).not.toContain('rtsp: true');
    expect(r.obsLocal.rtsp()).toEqual({ enabled: false, port: null, reason: RTSP_OFF_WITH_SERVER_MODE });
    expect(await r.secretStored()).toBeNull();
    expect(r.obsLocal.loaded).toBe(false);
    // No new user: whatever password is tried, on any path, over any protocol.
    for (const protocol of ['rtsp', 'srt', 'rtmp'] as const) {
      for (const p of ['live/landscape', 'live/vertical', 'guest/q7m2x9k4tb']) {
        expect(r.allowed({ protocol, path: p, user: 'ctdobs', password: 'anything-at-all', query: 'key=anything-at-all' }), `${protocol} ${p}`).toBe(false);
      }
    }
    // No new publisher either: an input an admin left marked takes no local key.
    r.obsLocal.mark('default', ['landscape']);
    expect(r.obsLocal.publishKey('default', 'landscape')).toBeNull();
    expect(r.allowed({ action: 'publish', protocol: 'srt', query: 'key=' })).toBe(false);
    expect(r.patches).toEqual([]);
  });

  it('the paths, the users and every other line of the config are what a Relay without CTD OBS has', async () => {
    const r = await rig({ on: false });
    const yml = await r.yml();
    const authPort = Number(/authHTTPAddress: "?http:\/\/127\.0\.0\.1:(\d+)/.exec(yml)?.[1]);
    expect(authPort).toBeGreaterThan(0);
    const plain = buildMediaMtxConfig({ rtmpPort: 1935, apiPort: 9997, authPort, hlsPort: null, srtPort: 8890, srtPassphrase: null });
    // The only difference: the settings of a listener that is off (`rtsp: false` is in both).
    const extra = yml.split('\n').filter((l) => !plain.split('\n').includes(l));
    expect(extra).toEqual(['rtspTransports: [tcp]', 'rtspEncryption: "no"', 'rtspAddress: "127.0.0.1:8554"', 'rtspAuthMethods: [basic]']);
    expect(plain.split('\n').filter((l) => !yml.split('\n').includes(l))).toEqual([]);
    expect(yml).not.toContain('ctdobs');
  });

  it('OBS_LOCAL_RTSP_PORT=0: no RTSP lines at all, on or off', async () => {
    const r = await rig({ on: true, rtspPort: 0, forced: true });
    expect((await r.yml()).split('\n').filter((l) => l.startsWith('rtsp'))).toEqual(['rtsp: false']);
    expect(r.obsLocal.rtsp()).toMatchObject({ enabled: false, port: null });
    expect(r.obsLocal.rtsp().reason).toContain('OBS_LOCAL_RTSP_PORT=0');
  });
});

describe('CTD OBS on: the RTSP listener is loopback only and follows the switch', () => {
  it('on at start: `rtsp: true` on 127.0.0.1, TCP only; the secret is made; `ctdobs` reads a guest path with its password', async () => {
    const r = await rig({ on: true, forced: true });
    const lines = (await r.yml()).split('\n');
    for (const l of ['rtsp: true', 'rtspTransports: [tcp]', 'rtspEncryption: "no"', 'rtspAddress: "127.0.0.1:8554"', 'rtspAuthMethods: [basic]']) expect(lines).toContain(l);
    expect(r.obsLocal.rtsp()).toEqual({ enabled: true, port: 8554, reason: null });
    expect(await r.secretStored()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.patches).toEqual([]); // MediaMTX started with it: nothing to tell
  });

  it('switched on while Relay runs: MediaMTX is told `rtsp: true` and nothing else, and is not restarted', async () => {
    const r = await rig({ on: false });
    await r.test.obs.setEnabled(true);
    await r.obsLocal.sync();
    expect(r.patches).toEqual([{ url: 'http://127.0.0.1:9997/v3/config/global/patch', body: { rtsp: true } }]);
    expect(r.spawns()).toBe(1); // the MediaMTX that was running still is
    expect((await r.yml()).split('\n')).toContain('rtsp: true'); // and a later restart of it reads the same
    expect(r.obsLocal.rtsp()).toEqual({ enabled: true, port: 8554, reason: null });
    expect(await r.secretStored()).toMatch(/^[A-Za-z0-9_-]{43}$/);

    await r.test.obs.setEnabled(false);
    await r.obsLocal.sync();
    expect(r.patches.at(-1)).toEqual({ url: 'http://127.0.0.1:9997/v3/config/global/patch', body: { rtsp: false } });
    expect((await r.yml()).split('\n')).toContain('rtsp: false');
    expect(r.obsLocal.rtsp()).toEqual({ enabled: false, port: null, reason: RTSP_OFF_WITH_SERVER_MODE });
    expect(r.spawns()).toBe(1);
    // The secret stays (it is encrypted at rest and worth nothing while off); no credential comes of it.
    expect(r.obsLocal.readPassword('guest/q7m2x9k4tb')).toBeNull();
    await r.obsLocal.sync(); // told twice: nothing more to do
    expect(r.patches).toHaveLength(2);
  });

  it('asked twice at once (the child\'s start and the route that switched it): MediaMTX is told once, and RTSP is on', async () => {
    let taken = false; // once MediaMTX listens on the port, a port check finds it taken
    const r = await rig({ on: false, portFree: () => !taken });
    await r.test.obs.setEnabled(true);
    await Promise.all([r.obsLocal.sync(), r.obsLocal.sync()]);
    expect(r.patches).toEqual([{ url: 'http://127.0.0.1:9997/v3/config/global/patch', body: { rtsp: true } }]);
    taken = true;
    await r.obsLocal.sync(); // asked again later: the port is MediaMTX's own, not "in use"
    expect(r.obsLocal.rtsp()).toEqual({ enabled: true, port: 8554, reason: null });
    expect(r.patches).toHaveLength(1);
  });

  it('the port is taken: RTSP stays off with the reason, RTMP is not touched', async () => {
    const r = await rig({ on: false, portFree: false });
    await r.test.obs.setEnabled(true);
    await r.obsLocal.sync();
    expect(r.patches).toEqual([]);
    expect(r.spawns()).toBe(1);
    expect(r.obsLocal.rtsp().enabled).toBe(false);
    expect(r.obsLocal.rtsp().reason).toContain('TCP port 8554 on 127.0.0.1 is already in use');
    expect((await r.yml()).split('\n')).toContain('rtsp: false');
  });

  it('MediaMTX cannot be told: asked what it runs with and told once more, then not restarted for it, and the status says why RTSP is off', async () => {
    const r = await rig({ on: false, patchFails: true });
    await r.test.obs.setEnabled(true);
    await r.obsLocal.sync();
    expect(r.spawns()).toBe(1);
    expect(r.patches.map((p) => p.body)).toEqual([{ rtsp: true }, { rtsp: true }]); // twice, no more
    expect(r.obsLocal.rtsp().enabled).toBe(false);
    expect(r.obsLocal.rtsp().reason).toMatch(/Restart Relay/);
    expect((await r.yml()).split('\n')).toContain('rtsp: false');
  });

  it('the answer to the request is lost but MediaMTX took it: RTSP is on, not "restart Relay" (seen in CI with a real MediaMTX)', async () => {
    const r = await rig({ on: false, patchAnswerLost: true });
    await r.test.obs.setEnabled(true);
    await r.obsLocal.sync();
    expect(r.patches.map((p) => p.body)).toEqual([{ rtsp: true }]); // it had taken it: not told again
    expect(r.obsLocal.rtsp()).toEqual({ enabled: true, port: 8554, reason: null });
    expect((await r.yml()).split('\n')).toContain('rtsp: true');
    expect(r.spawns()).toBe(1);
  });

  it('no credential reaches the log: not the secret, not a read password, not a publish key', async () => {
    const r = await rig({ on: true, forced: true });
    r.obsLocal.mark('default', ['landscape']);
    const key = r.obsLocal.publishKey('default', 'landscape')!;
    const pass = r.obsLocal.readPassword('guest/q7m2x9k4tb')!;
    const secret = (await r.secretStored())!;
    // The auth hook's own lines: a wrong password as `ctdobs`, and a publish with a wrong key.
    expect(r.allowed({ path: 'guest/q7m2x9k4tb', user: 'ctdobs', password: `${pass}x` })).toBe(false);
    expect(r.allowed({ action: 'publish', protocol: 'srt', query: `key=${key}`, ip: '203.0.113.9' })).toBe(false);
    await r.test.obs.stop();
    await r.media.stop();
    await flush();
    const text = r.log();
    for (const s of [key, pass, secret]) expect(text).not.toContain(s);
  });
});

describe('"where OBS streams from": the child\'s own loopback publish does not count', () => {
  // Relay records a publisher's address as the OBS host it dials as a fallback (api/obs-relay.ts:
  // detectHost, lastSeenHost, from media.publisherAddress). The CTD OBS on this server publishes
  // into its own inputs from 127.0.0.1: that address must never become "the OBS".
  async function publishing(by: 'the local OBS' | 'a desktop OBS on this machine') {
    const bin = path.join(tmp, 'bin', 'mediamtx');
    await fs.mkdir(path.dirname(bin), { recursive: true });
    await fs.writeFile(bin, '');
    await fs.chmod(bin, 0o755);
    const config = { dataDir: tmp, rtmpPort: 1935, srtPort: 8890, mediamtxApiPort: 9997, mediamtxBin: bin, srtlaPort: 0, obsLocalRtspPort: 8554 } as AppConfig;
    const repos = createRepos(openDatabase(':memory:'), createSecretBox(crypto.randomBytes(32)));
    const obsLocal = new ObsLocal({ secrets: repos.secrets.scoped(OBS_LOCAL_SECRET_SCOPE), settings: repos.settings, log: captureLogger().log, server: () => ({ enabled: true, profileId: 'default' }) });
    const fetchImpl = (async (url: string) => {
      const u = String(url);
      if (u.includes('/v3/paths/list')) {
        return new Response(JSON.stringify({ items: [{ name: 'live/landscape', online: true, ready: true, tracks2: [], inboundBytes: 1000, source: { type: 'srtConn', id: 'c1' } }] }));
      }
      if (u.includes('/v3/srt/conns/get/c1')) return new Response(JSON.stringify({ id: 'c1', remoteAddr: '127.0.0.1:40123', state: 'publish', path: 'live/landscape' }));
      return new Response(JSON.stringify({ items: [] }));
    }) as unknown as typeof fetch;
    const media = createMediaServer(
      { config, bus: new EventBus(), log: captureLogger().log, repos, obsLocal },
      { spawn: fakeSpawn().spawn, fetch: fetchImpl, readyTimeoutMs: 0, pollIntervalMs: 10, udpPortFree: async () => true, tcpPortFree: async () => true, probe: null },
    );
    cleanup.push(() => media.stop());
    await media.start();
    obsLocal.mark('default', ['landscape']);
    if (by === 'the local OBS') {
      // As the auth hook does when it lets the local OBS in with its own key.
      expect(media.authorize({ user: '', password: '', ip: '127.0.0.1', action: 'publish', path: 'live/landscape', protocol: 'srt', id: null, query: `key=${obsLocal.publishKey('default', 'landscape')}` })).toBe(true);
    }
    for (let i = 0; i < 100 && !media.feed('default', 'landscape').online; i++) await new Promise((r) => setTimeout(r, 10));
    expect(media.feed('default', 'landscape').online).toBe(true);
    return { media, obsLocal };
  }

  it('the CTD OBS on this server publishing into its input: no address to remember', async () => {
    const { media, obsLocal } = await publishing('the local OBS');
    expect(obsLocal.isPublishing('default', 'landscape')).toBe(true);
    expect(await media.publisherAddress!('default')).toBeNull();
  });

  it('(control) a desktop OBS on the same machine, with the profile\'s own key, is found as before', async () => {
    const { media, obsLocal } = await publishing('a desktop OBS on this machine');
    expect(obsLocal.isPublishing('default', 'landscape')).toBe(false);
    expect(await media.publisherAddress!('default')).toBe('127.0.0.1');
  });
});
