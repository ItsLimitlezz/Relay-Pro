// Relay Max: what the CTD OBS on this server gets on the endpoints a PAIRED CTD OBS uses
// (api/obs-builtin.ts), on a Relay as main() builds it, asked over the real loopback internal link.
// And the other half, which matters as much: every other client gets byte for byte what it got
// before, on either listener, with CTD OBS on or off.

import { afterEach, describe, expect, it } from 'vitest';
import type { GuestFeedList } from '../../../shared/guest-feeds.js';
import { DEFAULT_PROFILE_ID } from '../../../shared/types.js';
import { srtEncryptionOf } from '../media/srt-encryption.js';
import { closeLinkRelays, linkRelay, type LinkRelay } from '../studio/obs-link-test-helpers.js';
import { OBS_LINK_SCOPES } from '../studio/obs-link.js';
import { guestFeedsOf } from './guest-feeds.js';
import type { ObsBuiltinIngest } from './obs-builtin.js';
import type { ApiFeed, ApiIngest } from './types.js';

afterEach(closeLinkRelays);

/** A token as pairing gives the CTD OBS plugin on a desktop: the same scopes, not the built-in one. */
const pairedToken = (r: LinkRelay) => r.services.repos.apiTokens.create({ name: 'CTD OBS plugin (Studio PC)', scopes: [...OBS_LINK_SCOPES], createdBy: 'admin' }).secret;

/** CTD OBS on, its child "started" (token, marks), MediaMTX's listeners as they are once it runs. */
async function on(): Promise<LinkRelay & { guest: string }> {
  const r = await linkRelay({ RELAY_PRO_OBS: '1' });
  await r.mediaUp();
  r.childStarts();
  const guest = await guestFeedsOf(r.services)!.create(DEFAULT_PROFILE_ID, 'Phone cam');
  return Object.assign(r, { guest: guest.slot });
}

/** Every URL-looking string in an answer. */
const urls = (text: string) => text.match(/[a-z]+:\/\/[^"\s]+/g) ?? [];

describe('GET /profiles/{id}/ingest for the built-in token', () => {
  it('feeds[].srtUrl: loopback SRT into the profile\'s own inputs with the server OBS\'s own key and the passphrase', async () => {
    const r = await on();
    const res = await r.internal('GET', '/profiles/default/ingest', r.secret());
    expect(res.status, res.text).toBe(200);
    const ingest = res.json() as ObsBuiltinIngest;
    const passphrase = srtEncryptionOf(r.services)!.passphrase()!;
    expect(passphrase).toBeTruthy();
    expect(ingest.profileId).toBe('default');
    expect(ingest.feeds.map((f) => f.feed)).toEqual(['landscape', 'vertical']);
    for (const f of ingest.feeds) {
      const key = r.obsLocal.publishKey('default', f.feed)!;
      expect(f.srtUrl).toBe(`srt://127.0.0.1:8890?streamid=publish:live/${f.feed}:key=${key}&latency=20000&passphrase=${passphrase}`);
      expect(f.srtUrlReason).toBeNull();
      // Never RTMP for this token: the RTMP fields are empty, and there is no SRTLA address.
      expect([f.streamKey, f.fullUrl, f.srtla]).toEqual(['', '', null]);
    }
    expect(ingest.serverUrl).toBe('');
    expect(ingest.feeds[0]!.srtUrl).not.toBe(ingest.feeds[1]!.srtUrl);
    // Never RTMP, never a host that is not loopback, never the profile's own OBS key.
    expect(res.text).not.toMatch(/rtmps?:/i);
    for (const u of urls(res.text)) expect(u).toMatch(/^srt:\/\/127\.0\.0\.1:8890\?/);
    const own = await r.services.media.ingestKeys('default');
    for (const k of [own.landscape, own.vertical]) expect(res.text).not.toContain(k);
    expect(Object.keys(ingest).sort()).toEqual(['feeds', 'profileId', 'serverUrl', 'srt', 'srtlaStatus']); // ApiIngest's own shape
  });

  it('srtUrl is null, with the reason, for an input that is not marked; and for both when SRT is off', async () => {
    const r = await on();
    await r.obsLocal.setMarked('default', { vertical: false });
    let ingest = (await r.internal('GET', '/profiles/default/ingest', r.secret())).json() as ObsBuiltinIngest;
    expect(ingest.feeds[0]!.srtUrl).toMatch(/^srt:\/\/127\.0\.0\.1:8890\?streamid=publish:live\/landscape:key=/);
    expect(ingest.feeds[1]).toMatchObject({ feed: 'vertical', srtUrl: null, streamKey: '', fullUrl: '', srtla: null });
    expect(ingest.feeds[1]!.srtUrlReason).toMatch(/^This input is not fed by the Switcher\./);

    (r.services.media as unknown as { srtStatus: () => unknown }).srtStatus = () => ({ enabled: false, port: null, encrypted: false, reason: 'SRT is turned off on this server (SRT_PORT=0).' });
    const res = await r.internal('GET', '/profiles/default/ingest', r.secret());
    ingest = res.json() as ObsBuiltinIngest;
    expect(ingest.feeds.map((f) => f.srtUrl)).toEqual([null, null]);
    expect(ingest.feeds[0]!.srtUrlReason).toBe('SRT is turned off on this server (SRT_PORT=0).');
    expect(urls(res.text)).toEqual([]); // and still no RTMP address to fall back on
  });

  it('another profile: only the inputs an admin marked there', async () => {
    const r = await on();
    const second = r.services.repos.profiles.create({ name: 'Second', color: null });
    let ingest = (await r.internal('GET', `/profiles/${second.id}/ingest`, r.secret())).json() as ObsBuiltinIngest;
    expect(ingest.feeds.map((f) => f.srtUrl)).toEqual([null, null]);
    await r.obsLocal.setMarked(second.id, { landscape: true });
    ingest = (await r.internal('GET', `/profiles/${second.id}/ingest`, r.secret())).json() as ObsBuiltinIngest;
    expect(ingest.feeds[0]!.srtUrl).toBe(`srt://127.0.0.1:8890?streamid=publish:live/${second.slug}/landscape:key=${r.obsLocal.publishKey(second.id, 'landscape')}&latency=20000&passphrase=${srtEncryptionOf(r.services)!.passphrase()}`);
    expect(ingest.feeds[1]!.srtUrl).toBeNull();
    expect((await r.internal('GET', '/profiles/nope/ingest', r.secret())).status).toBe(404);
  });
});

describe('input feeds for the built-in token: rtspReadUrl', () => {
  it('GET /profiles/{id}/guest-feeds: each feed with its loopback RTSP address and its own password; no srtReadUrl', async () => {
    const r = await on();
    const second = await guestFeedsOf(r.services)!.create(DEFAULT_PROFILE_ID, 'Second cam');
    const res = await r.internal('GET', '/profiles/default/guest-feeds', r.secret());
    expect(res.status, res.text).toBe(200);
    const list = res.json() as GuestFeedList;
    expect(list.guestFeeds.map((g) => g.slot).sort()).toEqual([r.guest, second.slot].sort());
    for (const g of list.guestFeeds) {
      expect(g.rtspReadUrl).toBe(`rtsp://ctdobs:${r.obsLocal.readPassword(`guest/${g.slot}`)}@127.0.0.1:8554/guest/${g.slot}`);
    }
    expect(list.guestFeeds[0]!.rtspReadUrl).not.toBe(list.guestFeeds[1]!.rtspReadUrl);
    expect(res.text).not.toContain('srtReadUrl');
    expect(res.text).not.toContain('streamid=read');
    for (const u of urls(res.text)) expect(u).toMatch(/^rtsp:\/\/ctdobs:[A-Za-z0-9_-]{43}@127\.0\.0\.1:8554\/guest\//);
  });

  it('absent (not null) while the RTSP listener is off', async () => {
    const r = await on();
    r.obsLocal.setRtsp({ enabled: false, port: null, reason: 'TCP port 8554 on 127.0.0.1 is already in use' });
    const guests = await r.internal('GET', '/profiles/default/guest-feeds', r.secret());
    expect((guests.json() as GuestFeedList).guestFeeds).toHaveLength(1);
    expect(guests.text).not.toContain('rtspReadUrl');
    expect((await r.internal('GET', '/status', r.secret())).text).not.toContain('rtspReadUrl');
  });

  it('LOOP GUARD: the inputs of the profile it runs are never input feeds, marked or not', async () => {
    const r = await on();
    const status = async () => (await r.internal('GET', '/status', r.secret())).json() as { feeds: ApiFeed[] };
    let feeds = (await status()).feeds;
    // They are in the list as ever (that is how it sees its outputs online), with no read address.
    expect(feeds.map((f) => f.feed)).toEqual(['landscape', 'vertical']);
    for (const f of feeds) expect(f).not.toHaveProperty('rtspReadUrl');
    // Unmarked: still its own profile's inputs, still never a feed to read.
    await r.obsLocal.setMarked('default', { landscape: false, vertical: false });
    feeds = (await status()).feeds;
    for (const f of feeds) expect(f).not.toHaveProperty('rtspReadUrl');
    const everything = [await r.internal('GET', '/status', r.secret()), await r.internal('GET', '/profiles/default/guest-feeds', r.secret()), await r.internal('GET', '/profiles/default/ingest', r.secret())].map((x) => x.text).join('\n');
    expect(everything).not.toMatch(/rtsp:\/\/[^"]*\/live\/(landscape|vertical)/);
    // And the lock behind what is offered: the auth hook refuses the read whatever password is tried.
    const password = r.obsLocal.readPassword('live/landscape')!;
    expect(r.services.media.authorize({ user: 'ctdobs', password, ip: '127.0.0.1', action: 'read', path: 'live/landscape', protocol: 'rtsp', id: null, query: '' })).toBe(false);
  });

  it('GET /status of another profile: its inputs are feeds while they are not marked as fed by CTD OBS (server)', async () => {
    const r = await on();
    const second = r.services.repos.profiles.create({ name: 'Second', color: null });
    await r.services.media.profileAdded(second);
    let feeds = ((await r.internal('GET', `/status?profile=${second.id}`, r.secret())).json() as { feeds: ApiFeed[] }).feeds;
    expect(feeds.map((f) => f.rtspReadUrl)).toEqual(['landscape', 'vertical'].map((f) => `rtsp://ctdobs:${r.obsLocal.readPassword(`live/${second.slug}/${f}`)}@127.0.0.1:8554/live/${second.slug}/${f}`));
    await r.obsLocal.setMarked(second.id, { vertical: true });
    feeds = ((await r.internal('GET', `/status?profile=${second.id}`, r.secret())).json() as { feeds: ApiFeed[] }).feeds;
    expect(feeds[0]).toHaveProperty('rtspReadUrl');
    expect(feeds[1]).not.toHaveProperty('rtspReadUrl');
  });
});

describe('every other client gets byte for byte what it got before', () => {
  const ROUTES = ['/profiles/default/ingest', '/profiles/default/guest-feeds', '/status'] as const;

  it('a paired-style token: the same answers with CTD OBS off and on, on either listener, and none of the built-in token\'s', async () => {
    const r = await linkRelay(); // CTD OBS off: Relay as it was before Relay Max
    const paired = pairedToken(r);
    const guest = await guestFeedsOf(r.services)!.create(DEFAULT_PROFILE_ID, 'Phone cam');
    // As once MediaMTX runs, with or without CTD OBS: SRT listening, its passphrase loaded.
    await srtEncryptionOf(r.services)!.load();
    const srtOn = () => ({ enabled: true, port: 8890, encrypted: true, reason: null });
    (r.services.media as unknown as { srtStatus: () => unknown }).srtStatus = srtOn;
    const ask = async (via: 'outside' | 'internal') => {
      const out: Record<string, string> = {};
      for (const route of ROUTES) {
        const res = await r[via]('GET', route, paired);
        expect(res.status, `${via} ${route}: ${res.text}`).toBe(200);
        // GET /status has two things that follow the switch, both on max before this and both
        // meant for every client: R1's additive `obs` block, and `session.autoGoLive`, which is off
        // for the profile CTD OBS feeds. Nothing else may differ.
        if (route === '/status') {
          const status = res.json() as { session: { autoGoLive: boolean }; obs?: unknown };
          out[route] = JSON.stringify({ ...status, session: { ...status.session, autoGoLive: undefined }, obs: undefined });
        } else out[route] = res.text;
      }
      return out;
    };
    const before = await ask('outside');
    // The internal link takes every token (the Studio's own, for one). An address in an answer is
    // built from the host the client asked, as ever, so each listener is compared with itself.
    const beforeInternal = await ask('internal');
    expect(before['/profiles/default/ingest']).toContain('rtmp://overlay.example.com:1935/live');

    // Server mode on: the token, the marks, the RTSP listener, the secret, the built-in answers.
    expect(await r.switchObs(true)).toBe(200);
    await r.mediaUp();
    (r.services.media as unknown as { srtStatus: () => unknown }).srtStatus = srtOn;
    r.childStarts();
    expect(r.obsLocal.marked('default')).toEqual(['landscape', 'vertical']);
    const builtinAnswers = await Promise.all(ROUTES.map((route) => r.internal('GET', route, r.secret())));
    expect(builtinAnswers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(builtinAnswers[0]!.text).toContain('srt://127.0.0.1:8890?streamid=publish:live/landscape:key=');
    expect(builtinAnswers[1]!.text).toContain(`rtsp://ctdobs:`);

    const afterOutside = await ask('outside');
    const afterInternal = await ask('internal');
    for (const route of ROUTES) {
      expect(afterOutside[route], `${route} on Relay's own port`).toBe(before[route]);
      expect(afterInternal[route], `${route} on the internal link`).toBe(beforeInternal[route]); // arriving on the link changes nothing by itself
    }
    // What the paired plugin gets is what it always got: RTMP, its profile's own keys, no loopback address of the server's OBS.
    const ingest = JSON.parse(afterOutside['/profiles/default/ingest']!) as ApiIngest;
    const own = await r.services.media.ingestKeys('default');
    expect(ingest.serverUrl).toMatch(/^rtmp:\/\//);
    expect(ingest.feeds[0]!.streamKey).toContain(own.landscape);
    expect(ingest.feeds[0]!.srtUrl).toContain(own.landscape);
    const all = Object.values(afterOutside).join('\n');
    for (const never of ['rtspReadUrl', 'srtUrlReason', 'ctdobs', r.obsLocal.publishKey('default', 'landscape')!, r.obsLocal.readPassword(`guest/${guest.slot}`)!]) expect(all).not.toContain(never);
    // And the built-in token's answers differ from them exactly where they should.
    expect(builtinAnswers[0]!.text).not.toBe(afterOutside['/profiles/default/ingest']);
    expect(builtinAnswers[1]!.text).not.toBe(afterOutside['/profiles/default/guest-feeds']);
  });

  it('the Studio\'s built-in token and a phone\'s token are not the server OBS\'s: ordinary answers on the internal link', async () => {
    const r = await on();
    const studio = r.services.repos.apiTokens.create({ name: 'Relay Pro Studio (built in)', scopes: ['status:read', 'chat:read', 'apps:read', 'apps:write'], createdBy: null }).secret;
    const phone = r.services.repos.apiTokens.create({ name: 'CTD Live', scopes: ['status:read', 'obs:control'], createdBy: 'admin' }).secret;
    for (const token of [studio, phone]) {
      const a = await r.internal('GET', '/profiles/default/guest-feeds', token);
      const b = await r.outside('GET', '/profiles/default/guest-feeds', token);
      expect(a.status).toBe(200);
      expect(a.text).toBe(b.text);
      expect(a.text).not.toContain('rtspReadUrl');
      expect((await r.internal('GET', '/status', token)).text).not.toContain('rtspReadUrl');
    }
  });

  it('unlinking and linking an input tells CTD OBS to ask again: guest.feeds.changed, and /ingest has the address back', async () => {
    // Found with the real CTD OBS: unlink, link again, and both outputs stayed "unset" for more than
    // 90 s, because nothing told the plugin that /ingest had an address again.
    const r = await on();
    const srt = async () => ((await r.internal('GET', '/profiles/default/ingest', r.secret())).json() as ObsBuiltinIngest).feeds.find((f) => f.feed === 'landscape')!.srtUrl;
    /** What the plugin's event stream got since `cursor` (GET /events/poll), and where it stands now. */
    const poll = async (cursor: string | null) => {
      const res = await r.internal('GET', `/events/poll?types=guest.feeds.changed${cursor ? `&after=${cursor}` : ''}`, r.secret());
      expect(res.status, res.text).toBe(200);
      const body = res.json() as { items: { type: string }[]; next: string };
      return { types: body.items.map((e) => e.type), next: body.next };
    };
    expect(await srt()).toMatch(/^srt:\/\/127\.0\.0\.1:/);
    let at = (await poll(null)).next;

    await r.obsLocal.setMarked('default', { landscape: false });
    const unlinked = await poll(at);
    expect(unlinked.types).toEqual(['guest.feeds.changed']);
    expect(await srt()).toBeNull(); // asked again now, the plugin shows "unset" with the reason
    at = unlinked.next;

    await r.obsLocal.setMarked('default', { landscape: true });
    const linked = await poll(at);
    expect(linked.types).toEqual(['guest.feeds.changed']);
    expect(await srt()).toMatch(/^srt:\/\/127\.0\.0\.1:/); // and asked again now, it has its address back
    at = linked.next;

    // Nothing changed: nothing said.
    await r.obsLocal.setMarked('default', { landscape: true });
    expect((await poll(at)).types).toEqual([]);
  });

  it('the events the built-in token reads carry no address: only the two GET answers do', async () => {
    const r = await on();
    r.services.bus.emit('guest-feeds-changed', { profileId: 'default', removed: [] } as never);
    const poll = await r.internal('GET', '/events/poll', r.secret());
    expect(poll.status).toBe(200);
    expect(poll.text).not.toContain('rtsp://');
    expect(poll.text).not.toContain('srt://');
  });
});

describe('GET /profiles/{id}/overlays for the built-in token', () => {
  const KEY = 'k3yOfTheOverlay';
  /** What the Studio registers for one overlay (overlay/src/connectors/defs/ctd-multistream-hub.js), with these addresses. */
  const overlay = (origin: string, addresses: Record<string, string> | null) => ({
    type: 'overlay',
    id: 'ovl_1:h:default',
    name: 'takeover — landscape',
    profileId: 'default',
    url: `${origin}/o/takeover?key=${KEY}`,
    width: 1920,
    height: 1080,
    meta: { canvas: 'landscape', slot: 'takeover-landscape', transparent: true, ...(addresses ? { addresses } : {}), scenes: [{ id: 'live', name: 'Live', url: `${origin}/o/takeover?key=${KEY}&scene=live` }, { id: 'brb', name: 'BRB', url: `${origin}/o/takeover?key=${KEY}&scene=brb` }] },
  });
  /** The Studio's app, registered by a token of its own; the overlays as each kind of client reads them. */
  async function shared(resources: unknown[]) {
    const r = await on();
    const studio = r.services.repos.apiTokens.create({ name: 'Studio', scopes: ['apps:read', 'apps:write'], createdBy: 'admin' }).secret;
    const put = await r.outside('PUT', '/apps/ctd-overlay', studio, { name: 'CTD Overlay', kind: 'ctd-overlay', resources });
    expect(put.status, put.text).toBe(200);
    const read = async (via: 'internal' | 'outside', token: string) => ((await r[via]('GET', '/profiles/default/overlays', token)).json() as { items: { url: string; meta: { addresses?: Record<string, string>; scenes: { url: string }[] } }[] }).items;
    return { r, read, paired: pairedToken(r) };
  }

  it('the engine on this server gets the loopback address the Studio marked as its own, its scenes too; an OBS elsewhere gets the LAN one, with loopback only under that mark', async () => {
    const lan = 'http://192.0.2.10:4848';
    const here = 'http://127.0.0.1:4848';
    const { r, read, paired } = await shared([overlay(lan, { local: lan, builtin: here, default: 'local' })]);
    const [mine] = await read('internal', r.secret());
    expect(mine!.url).toBe(`${here}/o/takeover?key=${KEY}`);
    expect(mine!.meta.scenes.map((s) => s.url)).toEqual([`${here}/o/takeover?key=${KEY}&scene=live`, `${here}/o/takeover?key=${KEY}&scene=brb`]);
    // For the engine its local address is this machine: nothing it reads points off it.
    expect(mine!.meta.addresses).toEqual({ local: here, builtin: here, default: 'local' });
    // A desktop OBS's plugin, on either listener: byte for byte what the Studio registered.
    for (const via of ['outside', 'internal'] as const) {
      const [theirs] = await read(via, paired);
      expect(theirs!.url).toBe(`${lan}/o/takeover?key=${KEY}`);
      expect(theirs!.meta.scenes[0]!.url).toBe(`${lan}/o/takeover?key=${KEY}&scene=live`);
      expect(theirs!.meta.addresses).toEqual({ local: lan, builtin: here, default: 'local' });
    }
  });

  it('nothing is swapped without a loopback address under that mark, or when the URL is not at its default address', async () => {
    const lan = 'http://192.0.2.10:4848';
    const others: (Record<string, string> | null)[] = [null, { local: lan, default: 'local' }, { local: lan, builtin: 'http://192.0.2.99:4848', default: 'local' }, { local: lan, builtin: 'http://127.0.0.1:4848/x', default: 'local' }, { local: 'http://192.0.2.11:4848', builtin: 'http://127.0.0.1:4848', default: 'local' }];
    for (const addresses of others) {
      const { r, read } = await shared([overlay(lan, addresses)]);
      const [mine] = await read('internal', r.secret());
      expect(mine!.url, JSON.stringify(addresses)).toBe(`${lan}/o/takeover?key=${KEY}`);
      expect(mine!.meta.scenes[0]!.url).toBe(`${lan}/o/takeover?key=${KEY}&scene=live`);
      await closeLinkRelays();
    }
  });
});
