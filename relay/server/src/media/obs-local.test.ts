// CTD OBS on the server (docs/SRT.md → CTD OBS on the server): its loopback credentials, the inputs it
// feeds, and the auth hook's rules for them.

import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type { MediaMtxAuthRequest, SettingsRepo } from '../services.js';
import { authorizeMediaRequest, type IngestAuthState } from './authorize.js';
import { buildMediaMtxConfig } from './mediamtx-config.js';
import { CTD_OBS_SERVER, OBS_LOCAL_INPUTS_SETTING, OBS_LOCAL_SECRET, ObsLocal } from './obs-local.js';
import { parseFeedPath, type IngestRoute } from './paths.js';
import { memorySecrets } from './test-helpers.js';

const log = pino({ level: 'silent' });

function memorySettings(): SettingsRepo & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: <T>(k: string, fallback: T) => (data.has(k) ? (structuredClone(data.get(k)) as T) : fallback),
    set: (k, v) => void data.set(k, structuredClone(v)),
    delete: (k) => void data.delete(k),
  };
}

/** Server mode on (R1's word), CTD OBS running a profile these tests don't use. */
const ON = () => ({ enabled: true, profileId: 'the-profile-ctd-obs-runs' });

async function make(secrets = memorySecrets(), settings = memorySettings()) {
  const o = new ObsLocal({ secrets, settings, log, server: ON });
  await o.load();
  return { o, secrets, settings };
}

describe('ObsLocal', () => {
  it('makes one install secret, stores it encrypted and keeps it across restarts', async () => {
    const { o, secrets, settings } = await make();
    const stored = secrets.data.get(OBS_LOCAL_SECRET)!;
    expect(stored).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const again = new ObsLocal({ secrets, settings, log, server: ON });
    await again.load();
    expect(again.readPassword('live/landscape')).toBe(o.readPassword('live/landscape'));
  });

  it('replaces a stored secret that is not one it made', async () => {
    const secrets = memorySecrets({ [OBS_LOCAL_SECRET]: 'short' });
    await make(secrets);
    expect(secrets.data.get(OBS_LOCAL_SECRET)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('gives every path its own read password (a leading slash is the same path)', async () => {
    const { o } = await make();
    const a = o.readPassword('live/landscape')!;
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(o.readPassword('/live/landscape')).toBe(a);
    expect(o.readPassword('live/vertical')).not.toBe(a);
    expect(o.readPassword('guest/q7m2x9k4tb')).not.toBe(a);
    const other = (await make()).o;
    expect(other.readPassword('live/landscape')).not.toBe(a); // another install, another secret
  });

  it('has no credentials before load()', () => {
    const o = new ObsLocal({ secrets: memorySecrets(), settings: memorySettings(), log, server: ON });
    expect(o.readPassword('live/landscape')).toBeNull();
    expect(o.loaded).toBe(false);
  });

  it('hands out a publish key only for a marked input, distinct per profile and feed', async () => {
    const { o, settings } = await make();
    expect(o.publishKey('default', 'landscape')).toBeNull();
    expect(o.fedBy('default', 'landscape')).toBeNull();
    expect(await o.setMarked('default', { landscape: true, vertical: true })).toEqual(['landscape', 'vertical']);
    expect(settings.data.get(OBS_LOCAL_INPUTS_SETTING)).toEqual({ default: ['landscape', 'vertical'] });
    const l = o.publishKey('default', 'landscape')!;
    expect(l).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(o.publishKey('default', 'vertical')).not.toBe(l);
    await o.setMarked('p2', { landscape: true });
    expect(o.publishKey('p2', 'landscape')).not.toBe(l);
    expect(o.publishKey('p2', 'vertical')).toBeNull();
    expect(o.fedBy('default', 'landscape')).toBe(CTD_OBS_SERVER);
    expect(o.publishKey('default', 'landscape')).not.toBe(o.readPassword('live/landscape'));
    // Nothing changes: nothing to report.
    expect(await o.setMarked('default', { landscape: true })).toEqual([]);
  });

  it('tracks publishing, clears it when the feed goes offline or OBS with the profile key takes over', async () => {
    let t = Date.parse('2026-12-16T10:00:00Z');
    const settings = memorySettings();
    const o = new ObsLocal({ secrets: memorySecrets(), settings, log, now: () => t, server: ON });
    await o.load();
    await o.setMarked('default', { landscape: true });
    let changes = 0;
    o.onChange(() => changes++);
    o.published('default', 'landscape');
    t += 5_000;
    o.published('default', 'landscape'); // a reconnect keeps the first time
    expect(o.inputs('default').inputs.landscape).toEqual({ feed: 'landscape', fedBy: 'ctd-obs-server', publishing: true, since: '2026-12-16T10:00:00.000Z' });
    expect(o.inputs('default').inputs.vertical).toEqual({ feed: 'vertical', fedBy: null, publishing: false, since: null });
    o.feedChanged({ profileId: 'default', feed: 'landscape', online: true });
    expect(o.isPublishing('default', 'landscape')).toBe(true);
    o.feedChanged({ profileId: 'default', feed: 'landscape', online: false });
    expect(o.isPublishing('default', 'landscape')).toBe(false);
    o.published('default', 'landscape');
    o.replaced('default', 'landscape');
    expect(o.isPublishing('default', 'landscape')).toBe(false);
    expect(changes).toBe(4);
  });

  it('unmarking an input it is publishing into disconnects it', async () => {
    const { o } = await make();
    const kicked: string[] = [];
    o.attachMedia({ kick: async (p) => (kicked.push(p), true), inputPath: (id, feed) => (id === 'default' ? `live/${feed}` : null) });
    await o.setMarked('default', { landscape: true, vertical: true });
    o.published('default', 'vertical');
    await o.setMarked('default', { landscape: false });
    expect(kicked).toEqual([]); // landscape wasn't being published
    await o.setMarked('default', { vertical: false });
    expect(kicked).toEqual(['live/vertical']);
    expect(o.publishKey('default', 'vertical')).toBeNull();
    expect(o.marked('default')).toEqual([]);
  });

  it('forgets a deleted profile', async () => {
    const { o, settings } = await make();
    await o.setMarked('p2', { vertical: true });
    o.published('p2', 'vertical');
    o.profileRemoved('p2');
    expect(o.marked('p2')).toEqual([]);
    expect(o.isPublishing('p2', 'vertical')).toBe(false);
    expect(settings.data.get(OBS_LOCAL_INPUTS_SETTING)).toEqual({});
  });

  it('ignores a malformed setting', async () => {
    const settings = memorySettings();
    settings.data.set(OBS_LOCAL_INPUTS_SETTING, { default: ['landscape', 'sideways'], p2: 'vertical' });
    const { o } = await make(memorySecrets(), settings);
    expect(o.marked('default')).toEqual(['landscape']);
    expect(o.marked('p2')).toEqual([]);
  });
});

describe('ObsLocal: off means inert', () => {
  it('with server mode off: no secret is made, no credential exists, a mark counts for nothing', async () => {
    let on = false;
    const secrets = memorySecrets();
    const settings = memorySettings();
    const o = new ObsLocal({ secrets, settings, log, server: () => ({ enabled: on, profileId: 'default' }) });
    await o.load();
    expect(secrets.data.size).toBe(0); // nothing written while off
    expect(o.loaded).toBe(false);
    expect(o.on).toBe(false);
    expect(o.runProfile()).toBeNull();
    settings.data.set(OBS_LOCAL_INPUTS_SETTING, { default: ['landscape'] }); // left from when it was on
    expect(o.publishKey('default', 'landscape')).toBeNull();
    expect(o.readPassword('guest/q7m2x9k4tb')).toBeNull();
    expect(o.fedBy('default', 'landscape')).toBeNull();
    expect(o.inputs('default').inputs.landscape).toEqual({ feed: 'landscape', fedBy: null, publishing: false, since: null });

    on = true;
    await o.sync();
    expect(secrets.data.get(OBS_LOCAL_SECRET)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(o.publishKey('default', 'landscape')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(o.fedBy('default', 'landscape')).toBe(CTD_OBS_SERVER);

    on = false;
    expect(o.publishKey('default', 'landscape')).toBeNull(); // at once, before anything is told
    expect(o.readPassword('guest/q7m2x9k4tb')).toBeNull();
  });

  it('no server given, a null answer or a throwing one are all "off"', async () => {
    for (const server of [undefined, () => null, () => { throw new Error('no service'); }] as const) {
      const secrets = memorySecrets();
      const o = new ObsLocal({ secrets, settings: memorySettings(), log, ...(server ? { server } : {}) });
      await o.load();
      expect(o.on).toBe(false);
      expect(secrets.data.size).toBe(0);
    }
  });

  it('switched off while it publishes: the publisher is disconnected and RTSP is told to follow', async () => {
    let on = true;
    const kicked: string[] = [];
    let rtspSyncs = 0;
    const o = new ObsLocal({ secrets: memorySecrets(), settings: memorySettings(), log, server: () => ({ enabled: on, profileId: 'default' }) });
    o.attachMedia({ kick: async (p) => (kicked.push(p), true), inputPath: (_id, feed) => `live/${feed}`, syncRtsp: async () => void rtspSyncs++ });
    await o.load();
    o.mark('default', ['landscape', 'vertical']);
    o.published('default', 'vertical');
    on = false;
    await o.sync();
    expect(kicked).toEqual(['live/vertical']);
    expect(o.isPublishing('default', 'vertical')).toBe(false);
    expect(rtspSyncs).toBe(1);
  });

  it('never marks an input while its profile is live; unmarking is always allowed', async () => {
    const liveNow = new Set<string>(['default']);
    const settings = memorySettings();
    const o = new ObsLocal({ secrets: memorySecrets(), settings, log, server: ON, isLive: (id) => liveNow.has(id) });
    await o.load();
    await expect(o.setMarked('default', { landscape: true })).rejects.toMatchObject({ statusCode: 409, code: 'session_live' });
    expect(() => o.mark('default', ['landscape', 'vertical'])).toThrow(/live/);
    expect(settings.data.has(OBS_LOCAL_INPUTS_SETTING)).toBe(false);
    liveNow.clear();
    expect(o.mark('default', ['landscape', 'vertical'])).toEqual(['landscape', 'vertical']);
    expect(o.mark('default', ['landscape'])).toEqual([]); // already marked: nothing to do, even while live
    liveNow.add('default');
    expect(o.mark('default', ['vertical'])).toEqual([]);
    expect(await o.setMarked('default', { vertical: false })).toEqual(['vertical']);
    // A liveness check that fails is not "offline".
    const broken = new ObsLocal({ secrets: memorySecrets(), settings: memorySettings(), log, server: ON, isLive: () => { throw new Error('no engine'); } });
    await expect(broken.setMarked('default', { landscape: true })).rejects.toMatchObject({ code: 'session_live' });
  });

  it('the profile it runs: both inputs are its outputs, whatever is marked', async () => {
    const o = new ObsLocal({ secrets: memorySecrets(), settings: memorySettings(), log, server: () => ({ enabled: true, profileId: 'p-run' }) });
    expect(o.ownOutput('p-run')).toBe(true);
    expect(o.ownOutput('default')).toBe(false);
    const off = new ObsLocal({ secrets: memorySecrets(), settings: memorySettings(), log, server: () => ({ enabled: false, profileId: 'p-run' }) });
    expect(off.ownOutput('p-run')).toBe(false);
  });
});

// ---- the auth hook ---------------------------------------------------------

const PROFILE_KEY = 'LandscapeKey_0123456789ab';
const LOCAL_KEY = 'LocalObsPublishKey_0123456789abcdefghijklmn';
const READ_PASS = 'LocalObsReadPassword_0123456789abcdefghijkl';

function req(o: Partial<MediaMtxAuthRequest>): MediaMtxAuthRequest {
  return { user: '', password: '', ip: '127.0.0.1', action: 'read', path: 'live/landscape', protocol: 'rtsp', id: null, query: '', ...o };
}

function state(extra: Partial<IngestAuthState> = {}) {
  const published: string[] = [];
  const srtlaAsked: string[] = [];
  const auth: IngestAuthState = {
    readerPassword: 'ReaderPass_0123456789abcd',
    publishKey: (r: IngestRoute) => (r.slug === null ? (r.feed === 'landscape' ? PROFILE_KEY : 'VerticalKey_0123456789abc') : null),
    guestExists: (slot) => slot === 'q7m2x9k4tb',
    guestKey: () => null,
    obsLocalReadPassword: (p) => (p === 'live/vertical' ? null /* an input it feeds */ : `${READ_PASS}:${p}`),
    obsLocalPublishKey: (r) => (r.slug === null && r.feed === 'landscape' ? LOCAL_KEY : null),
    obsLocalPublished: (r) => void published.push(r.feed),
    srtlaAdmit: (p) => (srtlaAsked.push(p), false),
    ...extra,
  };
  return { auth, published, srtlaAsked };
}

describe('authorizeMediaRequest: CTD OBS on the server', () => {
  it('reads a feed or a guest slot over loopback RTSP with that path’s password only', () => {
    const { auth } = state();
    const ok = (o: Partial<MediaMtxAuthRequest>) => authorizeMediaRequest(req({ user: 'ctdobs', password: `${READ_PASS}:${o.path ?? 'live/landscape'}`, ...o }), auth);
    expect(ok({})).toBe(true);
    expect(ok({ ip: '::1' })).toBe(true);
    expect(ok({ path: 'guest/q7m2x9k4tb' })).toBe(true);
    expect(ok({ ip: '192.0.2.20' })).toBe(false); // never off this machine
    expect(ok({ protocol: 'srt' })).toBe(false); // SRT loopback proves nothing (srtla_rec)
    expect(ok({ protocol: 'rtmp' })).toBe(false);
    expect(ok({ user: 'internal' })).toBe(false);
    expect(ok({ action: 'publish' })).toBe(false); // read only
    expect(ok({ path: 'guest/aaaaaaaaaa' })).toBe(false); // no such slot
    expect(ok({ path: 'live/vertical' })).toBe(false); // an input it feeds: no loop
    expect(authorizeMediaRequest(req({ user: 'ctdobs', password: `${READ_PASS}:guest/q7m2x9k4tb` }), auth)).toBe(false); // another path's password
    expect(authorizeMediaRequest(req({}), auth)).toBe(false); // RTSP's first, credential-less ask
  });

  it('NEVER reads over SRT: not with the password as the streamid key, not as Basic auth, not from loopback', () => {
    // Over SRT a loopback address proves nothing (srtla_rec forwards bonded senders from 127.0.0.1),
    // and the SRT port is the one that may be forwarded: a loopback-only grant never applies to it.
    const { auth } = state();
    const pass = `${READ_PASS}:guest/q7m2x9k4tb`;
    const srt = (o: Partial<MediaMtxAuthRequest>) => authorizeMediaRequest(req({ protocol: 'srt', path: 'guest/q7m2x9k4tb', ...o }), auth);
    expect(srt({ query: `key=${pass}` })).toBe(false);
    expect(srt({ query: `key=${pass}`, ip: '::1' })).toBe(false);
    expect(srt({ user: 'ctdobs', password: pass })).toBe(false);
    expect(srt({ user: 'ctdobs', password: pass, query: `key=${pass}` })).toBe(false);
    expect(srt({ path: 'live/landscape', query: `key=${READ_PASS}:live/landscape` })).toBe(false);
    for (const protocol of ['rtmp', 'hls', 'webrtc'] as const) {
      expect(authorizeMediaRequest(req({ protocol, path: 'guest/q7m2x9k4tb', user: 'ctdobs', password: pass, query: `key=${pass}` }), auth), protocol).toBe(false);
    }
    // The same request over RTSP is the one that works.
    expect(authorizeMediaRequest(req({ path: 'guest/q7m2x9k4tb', user: 'ctdobs', password: pass }), auth)).toBe(true);
  });

  it('reads nothing when the media server has no credentials for it', () => {
    const { auth } = state({ obsLocalReadPassword: () => null });
    expect(authorizeMediaRequest(req({ user: 'ctdobs', password: `${READ_PASS}:live/landscape` }), auth)).toBe(false);
  });

  it('publishes into a marked input with its own key, over SRT from loopback only, without taking an SRTLA group', () => {
    const { auth, published, srtlaAsked } = state();
    const pub = (o: Partial<MediaMtxAuthRequest>) => authorizeMediaRequest(req({ action: 'publish', protocol: 'srt', query: `key=${LOCAL_KEY}`, ...o }), auth);
    expect(pub({})).toBe(true);
    expect(published).toEqual(['landscape']);
    expect(srtlaAsked).toEqual([]);
    expect(pub({ ip: '203.0.113.9' })).toBe(false);
    expect(pub({ protocol: 'rtmp' })).toBe(false);
    expect(pub({ path: 'live/vertical' })).toBe(false); // not marked: no key
    expect(pub({ action: 'read' })).toBe(false); // a publish key never reads
    expect(published).toEqual(['landscape']);
  });

  it('tells the media server when a guest route takes an input over', () => {
    const taken: string[] = [];
    const { auth } = state({ routeKey: () => 'RouteKey_0123456789abcdef', routePublished: (r) => void taken.push(r.feed) });
    expect(authorizeMediaRequest(req({ action: 'publish', protocol: 'rtmp', query: 'key=RouteKey_0123456789abcdef' }), auth)).toBe(true);
    expect(taken).toEqual(['landscape']);
    expect(authorizeMediaRequest(req({ action: 'publish', protocol: 'srt', query: 'key=RouteKey_0123456789abcdef' }), auth)).toBe(false);
    expect(taken).toEqual(['landscape']);
  });

  it("refuses the profile's own key on an input the server's CTD OBS feeds: one publisher, no fight", () => {
    // MediaMTX lets the last publisher win, so a desktop OBS and the child would kick each other off
    // the input for as long as both reconnect (seen: the platform push retrying for 8 s mid-show).
    const desktopPublished: string[] = [];
    const { auth, published } = state({ srtlaAdmit: () => true, obsPublished: (r) => void desktopPublished.push(r.feed) });
    const desktop = (o: Partial<MediaMtxAuthRequest>) => authorizeMediaRequest(req({ action: 'publish', protocol: 'rtmp', ip: '198.51.100.5', query: `key=${PROFILE_KEY}`, ...o }), auth);
    expect(desktop({})).toBe(false); // landscape is marked
    expect(desktop({ protocol: 'srt' })).toBe(false);
    expect(desktop({ ip: '127.0.0.1', protocol: 'srt' })).toBe(false); // nor as the child would send it
    expect(desktopPublished).toEqual([]);
    // The input next to it is not marked: the desktop's key works there as it always did.
    expect(desktop({ path: 'live/vertical', query: 'key=VerticalKey_0123456789abc' })).toBe(true);
    expect(desktopPublished).toEqual(['vertical']);
    expect(published).toEqual([]);
  });

  it("leaves the profile's own key (on an input that isn't marked) and the internal reader as they were", () => {
    const { auth, published } = state({ srtlaAdmit: () => true, obsLocalPublishKey: () => null });
    expect(authorizeMediaRequest(req({ action: 'publish', protocol: 'rtmp', ip: '198.51.100.5', query: `key=${PROFILE_KEY}` }), auth)).toBe(true);
    expect(authorizeMediaRequest(req({ protocol: 'rtmp', user: 'internal', password: 'ReaderPass_0123456789abcd' }), auth)).toBe(true);
    expect(published).toEqual([]);
  });
});

describe('MediaMTX config: the loopback RTSP listener', () => {
  it('is off unless asked for', () => {
    expect(buildMediaMtxConfig({ rtmpPort: 1935, apiPort: 9997, authPort: 41234 }).split('\n')).toContain('rtsp: false');
  });

  it('binds 127.0.0.1 only, TCP only (no RTP/RTCP UDP), no RTSPS, Basic auth for the hook', () => {
    const lines = buildMediaMtxConfig({ rtmpPort: 1935, apiPort: 9997, authPort: 41234, obsLocalRtspPort: 8554 }).split('\n');
    for (const l of ['rtsp: true', 'rtspTransports: [tcp]', 'rtspEncryption: "no"', 'rtspAddress: "127.0.0.1:8554"', 'rtspAuthMethods: [basic]']) expect(lines).toContain(l);
    expect(lines.some((l) => /^(rtpAddress|rtcpAddress|multicast|rtspsAddress)/.test(l))).toBe(false);
    expect(() => buildMediaMtxConfig({ rtmpPort: 1935, apiPort: 9997, authPort: 41234, obsLocalRtspPort: 70000 })).toThrow();
  });

  it('server mode off: `rtsp: false` (MediaMTX listens on nothing), the listener\'s settings in place for a later switch', () => {
    const lines = buildMediaMtxConfig({ rtmpPort: 1935, apiPort: 9997, authPort: 41234, obsLocalRtspPort: 8554, obsLocalRtspOn: false }).split('\n');
    expect(lines).toContain('rtsp: false');
    expect(lines).not.toContain('rtsp: true');
    expect(lines).toContain('rtspAddress: "127.0.0.1:8554"');
    expect(lines.filter((l) => l.startsWith('rtspAddress'))).toEqual(['rtspAddress: "127.0.0.1:8554"']); // never ":8554", never 0.0.0.0
  });

  it('a Relay with no CTD OBS (no port given) has the config it always had, whatever the switch says', () => {
    const before = buildMediaMtxConfig({ rtmpPort: 1935, apiPort: 9997, authPort: 41234 });
    expect(buildMediaMtxConfig({ rtmpPort: 1935, apiPort: 9997, authPort: 41234, obsLocalRtspPort: null, obsLocalRtspOn: true })).toBe(before);
    expect(before).not.toContain('rtspAddress');
  });
});

describe('paths the local OBS sees', () => {
  it('are profile inputs or guest slots', () => {
    expect(parseFeedPath('live/dprtmnt/vertical')).toEqual({ slug: 'dprtmnt', feed: 'vertical' });
  });
});
