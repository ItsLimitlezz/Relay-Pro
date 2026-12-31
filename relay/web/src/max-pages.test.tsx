// The pages of Relay Max as the app draws them (App.tsx) with someone signed in: the edition is read
// as a page of a Relay Max server has it. And that Relay Pro's app draws nothing of it.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import type { GuestFeed, GuestFeedList, GuestIngestInfo } from '@shared/guest-feeds';
import type { ConnectedApp, TlsStatus } from '@shared/types';
import { BUILD_STORAGE_KEY, PERSON_STORAGE_KEY } from './state/frame';

const html = (el: ReactElement) => renderToStaticMarkup(el);

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  const data = new Map([[PERSON_STORAGE_KEY, JSON.stringify({ v: 1, id: 'id-alex', username: 'alex', role: 'admin' })]]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: () => undefined, removeItem: () => undefined });
});

const edition = (max: boolean) => vi.doMock('./edition', () => ({ EDITION: max ? 'max' : 'pro', IS_MAX: max, PRODUCT_NAME: max ? 'Relay Max' : 'Relay Pro' }));

/** The parts of the header in the order of the document, which is the Tab key's. */
const headerParts = (out: string) => [...out.slice(out.indexOf('<header'), out.indexOf('</header>')).matchAll(/class="(brand|nav|profile-switcher|spacer|live-pill|user-menu)[ "]/g)].map((m) => m[1]);

describe('the app\'s frame, as it first draws', { timeout: 60_000 }, () => {
  it('Relay Max: its menu of five (the overlay page with the overlays on), and the status chip leads to /status', async () => {
    edition(true);
    const { default: App } = await import('./App');
    const out = html(<App />);
    expect(out).toContain('<span class="brand-text">Relay Max</span>');
    // Without a browser, as here, the Studio counts as off (state/shell.ts): four of the five.
    expect([...out.matchAll(/<a [^>]*class="nav-link"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1])).toEqual(['Studio', 'Library', 'Reports', 'Settings']);
    expect((await import('./components/AppShell')).STATUS_PILL_TO).toBe('/status');
    // One row: the menu stands in the top bar, after the brand, and nothing is under the bar.
    expect(headerParts(out)).toEqual(['brand', 'nav', 'profile-switcher', 'spacer', 'live-pill', 'user-menu']);
    expect(out).toContain('</div></header>');
    expect(out).not.toContain('class="sections'); // the Studio is no page of the Library or of Settings
  });

  it('Relay Pro: its own menu, the status chip leads to the dashboard, and no frame of sections around the dashboard', async () => {
    edition(false);
    const { default: App } = await import('./App');
    const out = html(<App />);
    expect([...out.matchAll(/<a [^>]*class="nav-link"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1])).toEqual(['Dashboard', 'Chat', 'Assets', 'Reports', 'Settings']); // the Studio counts as off here
    expect((await import('./components/AppShell')).STATUS_PILL_TO).toBe('/');
    // Two rows: the top bar, and the menu under it.
    expect(headerParts(out)).toEqual(['brand', 'profile-switcher', 'spacer', 'live-pill', 'user-menu', 'nav']);
    expect(out).toContain('</nav></header>');
    expect(out).not.toContain('class="sections');
  });
});

describe('where the source is, for everyone who uses the server (the AGPL)', { timeout: 60_000 }, () => {
  // An image's commit is one of the repository it is built from: in the other one that page doesn't exist.
  for (const [max, repo] of [[true, 'https://github.com/ItsLimitlezz/relay-max'], [false, 'https://github.com/ItsLimitlezz/Relay-Pro']] as const) {
    it(`${max ? 'Relay Max' : 'Relay Pro'}: the bottom line's build and About lead to its own repository`, async () => {
      edition(max);
      const build = JSON.stringify({ v: 1, version: '0.2.120', commit: 'd6b0c9e', buildDate: null, apiRevision: '1.24' });
      const person = JSON.stringify({ v: 1, id: 'id-alex', username: 'alex', role: 'admin' });
      vi.stubGlobal('localStorage', { getItem: (k: string) => ({ [PERSON_STORAGE_KEY]: person, [BUILD_STORAGE_KEY]: build })[k] ?? null, setItem: () => undefined, removeItem: () => undefined });
      const { default: App } = await import('./App');
      expect(html(<App />)).toContain(`<a href="${repo}/commit/d6b0c9e" target="_blank" rel="noreferrer">build d6b0c9e</a>`);
      const { AboutTab } = await import('./pages/settings/AboutTab');
      expect(html(<AboutTab version="0.2.120" />)).toContain(`<a href="${repo}" target="_blank" rel="noreferrer">Source code</a>`);
    });
  }
});

describe('the pages that are only said', () => {
  it('an address with no page says so and leads to the Studio', async () => {
    const { NotFoundPage } = await import('./pages/NotFoundPage');
    const out = html(<NotFoundPage />);
    expect(out).toContain('<h1>Page not found</h1>');
    expect(out).toMatch(/<a href="\/"[^>]*>Open the Studio<\/a>/);
  });

  it('a page for admins: Relay Pro\'s way back is its dashboard, Relay Max\'s the Studio', async () => {
    edition(false);
    expect(html((await import('./pages/AdminsOnly')).AdminsOnly())).toMatch(/<a href="\/"[^>]*>Back to dashboard<\/a>/);
    vi.resetModules();
    edition(true);
    expect(html((await import('./pages/AdminsOnly')).AdminsOnly())).toMatch(/<a href="\/"[^>]*>Back to the Studio<\/a>/);
  });
});

describe('its own parts, where the lists of Settings have them', () => {
  const app = (id: string, name: string): ConnectedApp => ({
    id, name, kind: 'ctd-obs-plugin', version: '0.1.0', baseUrl: null, capabilities: [], resources: [], tokenId: `t-${id}`, profileId: null,
    registeredAt: '2026-12-23T16:00:00Z', lastSeenAt: '2026-12-23T16:00:00Z', online: true,
  });
  const drawn = async (a: ConnectedApp) => {
    const { ConnectedAppsCard } = await import('./pages/settings/ApiTab');
    const out = html(<ConnectedAppsCard apps={[a]} profiles={[]} now={Date.parse('2026-12-23T16:00:10Z')} onRemove={() => Promise.resolve()} />);
    return out.slice(out.indexOf('<li class="item-row"'));
  };
  const who = async (actor: string) => (await import('./pages/settings/audit-merge')).studioAuditRow({ id: 'aud_1', at: '2026-12-23T16:00:00Z', action: 'user.create', actor }).who;

  it('Relay Max: the server\'s OBS is "OBS" and nothing to remove, another one is listed as before; what the server did itself is by nobody', async () => {
    edition(true);
    const own = await drawn(app('ctd-obs-server', 'OBS'));
    expect(own).toContain('<span>OBS</span>');
    expect(own).toContain('Online');
    expect(own).not.toMatch(/ctd-obs|0\.1\.0|Remove/);
    const other = await drawn(app('ctd-obs-plugin-studio-pc', 'OBS on the studio PC'));
    for (const text of ['ctd-obs-plugin-studio-pc', 'v0.1.0', '>Remove<']) expect(other).toContain(text);
    expect(await who('relay-pro')).toBeNull();
    expect(await who('alex')).toBe('alex');
  });

  it('Relay Pro: both lists say what they always said', async () => {
    edition(false);
    const own = await drawn(app('ctd-obs-server', 'CTD OBS (server)'));
    for (const text of ['>ctd-obs-plugin<', 'v0.1.0', 'ctd-obs-server', '>Remove<']) expect(own).toContain(text);
    expect(await who('relay-pro')).toBe('relay-pro');
  });
});

describe('how a camera sends its picture here', { timeout: 60_000 }, () => {
  const on = { enabled: true, port: 8890, latencyMs: 500, lanLatencyMs: 150, reason: null, encrypted: true };
  const info: GuestIngestInfo = {
    profileId: 'default',
    slot: 'q7m2x9k4tb',
    serverUrl: 'rtmp://relay.example.com:1935/guest',
    streamKey: 'q7m2x9k4tb?key=abc',
    fullUrl: 'rtmp://relay.example.com:1935/guest/q7m2x9k4tb?key=abc',
    srtUrl: 'srt://relay.example.com:8890?streamid=publish:guest/q7m2x9k4tb:key=abc&latency=500000&passphrase=Pass_0123456789',
    srt: on,
    srtla: {
      host: 'relay.example.com', port: 5000, streamId: 'publish:guest/q7m2x9k4tb:key=abc', passphrase: 'Pass_0123456789',
      url: 'srtla://relay.example.com:5000?streamid=publish:guest/q7m2x9k4tb:key=abc&passphrase=Pass_0123456789',
    },
  };
  const open: GuestIngestInfo = { ...info, srtUrl: 'srt://relay.example.com:8890?streamid=publish:guest/q7m2x9k4tb:key=abc&latency=500000', srt: { ...on, encrypted: false }, srtla: null };
  const none: GuestIngestInfo = { ...info, srtUrl: null, srt: { ...on, enabled: false, port: null, reason: 'UDP port 8890 is already in use on this machine, so SRT is off.', encrypted: false }, srtla: null };
  /** What is read: the text, and what stands in the fields (a secret one is masked: its label). */
  const read = (out: string) => out.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&gt;', '>').replaceAll('&lt;', '<');
  const camera = (over: Partial<GuestFeed>): GuestFeed => ({ slot: 'q7m2x9k4tb', name: 'Stage', key: 'active', online: false, since: null, video: null, audio: null, bitrateKbps: null, problem: null, ...over }) as GuestFeed;

  it('Relay Max: only addresses that it opens: the copied details, the guide and the help have no RTMP address', async () => {
    edition(true);
    const { ingestText } = await import('./state/guest-feeds');
    const { CameraDetailsView } = await import('./components/start/CameraStep');
    const { GuestHelp } = await import('./components/GuestFeedsCard');

    const text = ingestText('Stage', info)!;
    expect(text.split('\n').slice(0, 8)).toEqual([
      'Stage: how to send it to Relay Max (over SRT)',
      'Address in one line, for an app with one field for it (Moblin): srt://relay.example.com:8890?streamid=publish:guest/q7m2x9k4tb:key=abc&passphrase=Pass_0123456789',
      'In Moblin, set SRT(LA) → Implementation to "Official": its other one can\'t use the passphrase. And set the video codec of this stream to H.264/AVC, so that it can be watched in the browser too.',
      'For an app with a field for each part (Larix Broadcaster):',
      'Server: srt://relay.example.com:8890',
      'Stream ID: publish:guest/q7m2x9k4tb:key=abc',
      'Passphrase: Pass_0123456789',
      "Latency, in the app's settings: 500 ms suits the internet and can go lower on a good link; on the same network 150 ms is enough.",
    ]);
    expect(text).toContain(info.srtla!.url);
    const guide = read(html(<CameraDetailsView name="Stage" info={info} />));
    for (const label of ['Address in one line', 'Server', 'Stream ID', 'Passphrase', 'Several mobile networks at once (SRTLA)']) expect(guide).toContain(`>${label}</label>`);
    expect(guide).toContain('value="srt://relay.example.com:8890"');
    expect(guide).toContain('"Official"');
    const help = read(html(<GuestHelp />));
    expect(help).toContain('srt://<relay host>:<SRT port>?streamid=publish:guest/<slot>:key=<key>');
    for (const said of [text, guide, help]) expect(said).not.toMatch(/rtmp:\/\/|Full URL|Stream key:|guest feed:/);

    // Without encryption there is no passphrase, and any SRT of Moblin's will do.
    for (const said of [ingestText('Stage', open)!, read(html(<CameraDetailsView name="Stage" info={open} />))]) {
      expect(said).toContain('In Moblin, set the video codec of this stream to H.264/AVC, so that it can be watched in the browser too.');
      expect(said).not.toMatch(/Passphrase|passphrase|Official/);
    }
  });

  it('Relay Max with SRT off: says so and why, instead of an address that nobody can reach', async () => {
    edition(true);
    const { ingestText } = await import('./state/guest-feeds');
    const { CameraDetailsView } = await import('./components/start/CameraStep');
    expect(ingestText('Stage', none)).toBeNull();
    const guide = read(html(<CameraDetailsView name="Stage" info={none} />));
    expect(guide).toContain('UDP port 8890 is already in use on this machine, so SRT is off.');
    expect(guide).toContain('goes over SRT only.');
    expect(guide).not.toMatch(/rtmp|RTMP/);
    // A camera without a key has no address at all.
    expect(html(<CameraDetailsView name="Stage" info={{ ...none, streamKey: null, fullUrl: null }} />)).toBe('');
  });

  it('Relay Max: Settings says which ports a camera from outside needs, and where the passphrase goes; no word of RTMP', async () => {
    edition(true);
    const { HttpsTab } = await import('./pages/settings/HttpsTab');
    const { SrtEncryptionView } = await import('./pages/settings/SrtEncryptionCard');
    const { validateGeneral } = await import('./pages/settings/settings-helpers');
    const tls = { mode: 'auto', source: 'self-signed', subject: '203.0.113.7', notAfter: '2027-10-11T00:00:00Z', fingerprint256: 'AB:CD:EF', publicIp: '203.0.113.7', lastError: null, nextRenewalAt: null } as TlsStatus;
    const https = html(<HttpsTab tls={tls} onRefresh={() => undefined} refreshing={false} />);
    expect(https).toContain('<strong>UDP 8890</strong> (SRT), and <strong>UDP 5000</strong>');
    const encryption = (enabled: boolean) => read(html(<SrtEncryptionView data={{ enabled, passphrase: 'Pass_0123456789', upgradeNotice: false, changedAt: null, srt: on }} onChange={() => undefined} />));
    expect(encryption(true)).toContain('SRT(LA) → Implementation has to be "Official"');
    const port = validateGeneral({ publicBaseUrl: '', ingestHost: 'nas.local:8890', disconnectGraceSec: '15' }).ingestHost;
    expect(port).toBe('Leave out the port; it is added automatically.');
    for (const said of [https, encryption(true), encryption(false), port]) expect(said).not.toMatch(/RTMP|1935/);
  });

  it('the guide: a camera that sends H.265 is connected, for OBS shows it, and what H.264 is better for; one with AV1 is not', async () => {
    edition(true);
    const { wordsFor } = await import('@shared/words');
    const { guestFeedProblem: problem } = await import('@shared/feed-codec');
    wordsFor('max');
    const { CameraWaiting } = await import('./components/start/CameraStep');
    const drawn = (g: GuestFeed) => read(html(<CameraWaiting profileId="default" list={{ guestFeeds: [g], maxSlots: 4 } as unknown as GuestFeedList} camera={g} onChange={() => undefined} />));
    const sends = (codec: string) => {
      const video = { codec, width: 1920, height: 1080 } as unknown as GuestFeed['video'];
      return drawn(camera({ online: true, video, problem: problem({ online: true, video, audio: null }, 'Stage') }));
    };
    for (const codec of ['h264', 'hevc']) {
      expect(sends(codec)).toContain('class="alert alert-success"');
      expect(sends(codec)).toContain('>Camera connected<');
    }
    expect(sends('h264')).not.toContain('"Stage" sends');
    expect(sends('hevc')).toContain('"Stage" sends H.265 (HEVC) video. It shows in OBS, but it can\'t be watched in the browser. H.264 works in both: set it in the camera or its app.');
    expect(sends('av1')).toContain('class="alert alert-warn"');
    expect(sends('av1')).toContain("Camera connected, but its video isn't supported");
  });

  it('Relay Pro: the addresses it always gave, RTMP first', async () => {
    edition(false);
    const { ingestText } = await import('./state/guest-feeds');
    const { GuestHelp } = await import('./components/GuestFeedsCard');
    expect(ingestText('Stage', info)!.split('\n').slice(0, 4)).toEqual([
      'Relay Pro guest feed: Stage',
      `Server: ${info.serverUrl}`,
      `Stream key: ${info.streamKey}`,
      `Full URL (Larix and other one-field apps): ${info.fullUrl}`,
    ]);
    const help = read(html(<GuestHelp />));
    expect(help).toContain('rtmp://<relay host>:<RTMP port>/guest');
    expect(help).not.toMatch(/Official|address in one line/);
  });
});
