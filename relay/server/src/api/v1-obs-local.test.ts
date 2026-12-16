// /api/v1 CTD OBS on the server (docs/API.md §21, API 1.23) through the real routes: the media route only
// for loopback peers with ingest:read, marking inputs with system:admin, the state with status:read.

import { beforeEach, describe, expect, it } from 'vitest';
import { srtStatusOn } from '../../../shared/srt.js';
import type { ObsLocalMedia } from '../../../shared/obs-local.js';
import { DEFAULT_PROFILE_ID } from '../../../shared/types.js';
import { bindObsLocal, ObsLocal } from '../media/obs-local.js';
import { bindSrtEncryption, SrtEncryption } from '../media/srt-encryption.js';
import { createTestApi, type TestApi } from './test-helpers.js';

let t: TestApi;
let obsLocal: ObsLocal;
const online = new Set<string>();

const call = (method: 'GET' | 'PUT', url: string, token: string | null, payload?: unknown, remoteAddress = '127.0.0.1') =>
  t.app.inject({
    method,
    url,
    remoteAddress,
    headers: { host: 'relay.example.com', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });

beforeEach(async () => {
  t = await createTestApi();
  obsLocal = new ObsLocal({ secrets: t.services.repos.secrets.scoped('obs-local'), settings: t.services.repos.settings, log: t.services.log });
  await obsLocal.load();
  obsLocal.setRtsp({ enabled: true, port: 8554, reason: null });
  bindObsLocal(t.services, obsLocal);
  const media = t.services.media as unknown as Record<string, unknown>;
  media.srtStatus = () => srtStatusOn(8890, true);
  media.feed = (profileId: string, feed: string) => ({ profileId, feed, online: online.has(`${profileId}|${feed}`) });
  online.clear();
});

describe('v1 CTD OBS on the server', () => {
  it('GET /obs/local/media: loopback + ingest:read only; RTSP read URLs, no output until an input is marked', async () => {
    const token = t.token(['ingest:read'], 'ctd obs (server)');
    expect((await call('GET', '/api/v1/obs/local/media', null)).statusCode).toBe(401);
    expect((await call('GET', '/api/v1/obs/local/media', t.token(['status:read']))).statusCode).toBe(403);
    // Off this machine: the same answer as an unknown path.
    const lan = await call('GET', '/api/v1/obs/local/media', token, undefined, '192.168.1.20');
    expect(lan.statusCode).toBe(404);
    expect(lan.json().code).toBe('not_found');
    // Through the tunnel the peer is loopback, but Cloudflare's headers give it away.
    const tunneled = await t.app.inject({ method: 'GET', url: '/api/v1/obs/local/media', remoteAddress: '127.0.0.1', headers: { host: 'relay.example.com', authorization: `Bearer ${token}`, 'cf-connecting-ip': '203.0.113.9' } });
    expect(tunneled.statusCode).toBe(404);

    online.add(`${DEFAULT_PROFILE_ID}|landscape`);
    const g = await t.guests.create(DEFAULT_PROFILE_ID, 'Phone cam');
    const res = await call('GET', '/api/v1/obs/local/media', token);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const m = res.json() as ObsLocalMedia;
    expect(m.profileId).toBe(DEFAULT_PROFILE_ID);
    expect(m.rtsp).toEqual({ enabled: true, port: 8554, reason: null });
    expect(m.srt).toMatchObject({ enabled: true, port: 8890, encrypted: false, latencyMs: 20 }); // no SRT encryption bound here
    expect(m.feeds.map((f) => [f.kind, f.name, f.path, f.online])).toEqual([
      ['feed', 'Landscape', 'live/landscape', true],
      ['feed', 'Vertical', 'live/vertical', false],
      ['guest', 'Phone cam', `guest/${g.slot}`, false],
    ]);
    for (const f of m.feeds) {
      expect(f.url).toBe(`rtsp://ctdobs:${obsLocal.readPassword(f.path)}@127.0.0.1:8554/${f.path}`);
      expect(f.srtReadUrl).toBe(`srt://127.0.0.1:8890?streamid=read:${f.path}:key=${obsLocal.readPassword(f.path)}&latency=20000`);
    }
    expect(m.outputs.landscape).toEqual({ feed: 'landscape', path: 'live/landscape', marked: false, publishing: false, url: null });
  });

  it('a marked input becomes an output (loopback SRT, its own key, the passphrase) and leaves the feeds', async () => {
    const enc = new SrtEncryption({ secrets: t.services.repos.secrets.scoped('srt'), settings: t.services.repos.settings, log: t.services.log, existingInstall: async () => false });
    await enc.load();
    bindSrtEncryption(t.services, enc);
    const admin = t.token(['system:admin'], 'ops');
    const reader = t.token(['ingest:read'], 'ctd obs (server)');
    const before = (await call('GET', '/api/v1/obs/local/media', reader)).json() as ObsLocalMedia;

    expect((await call('PUT', `/api/v1/profiles/${DEFAULT_PROFILE_ID}/obs/local`, t.token(['status:read']), { landscape: true })).statusCode).toBe(403);
    expect((await call('PUT', `/api/v1/profiles/${DEFAULT_PROFILE_ID}/obs/local`, t.token(['system:admin'], 'one', DEFAULT_PROFILE_ID), { landscape: true })).statusCode).toBe(403);
    expect((await call('PUT', `/api/v1/profiles/${DEFAULT_PROFILE_ID}/obs/local`, admin, { landscape: 'yes' })).statusCode).toBe(400);
    expect((await call('PUT', `/api/v1/profiles/${DEFAULT_PROFILE_ID}/obs/local`, admin, { sideways: true })).statusCode).toBe(400);
    expect((await call('PUT', '/api/v1/profiles/nope/obs/local', admin, { landscape: true })).statusCode).toBe(404);

    const put = await call('PUT', `/api/v1/profiles/${DEFAULT_PROFILE_ID}/obs/local`, admin, { landscape: true, vertical: true });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json().inputs.landscape).toEqual({ feed: 'landscape', fedBy: 'ctd-obs-server', publishing: false, since: null });

    const m = (await call('GET', '/api/v1/obs/local/media', reader)).json() as ObsLocalMedia;
    expect(m.revision).not.toBe(before.revision);
    expect(m.feeds.filter((f) => f.kind === 'feed')).toEqual([]); // no loop: it doesn't read what it feeds
    const key = obsLocal.publishKey(DEFAULT_PROFILE_ID, 'landscape')!;
    expect(m.outputs.landscape.url).toBe(`srt://127.0.0.1:8890?streamid=publish:live/landscape:key=${key}&latency=20000&passphrase=${enc.passphrase()}`);
    expect(m.outputs.vertical.marked).toBe(true);
    expect(m.outputs.landscape.url).not.toContain('Lkey'); // never the profile's own OBS key

    const audit = t.services.repos.audit.list({ limit: 20 }).filter((e) => e.action === 'obs_local.inputs');
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(key);
  });

  it('GET /profiles/{id}/obs/local: status:read sees who feeds the inputs, never a secret', async () => {
    await obsLocal.setMarked(DEFAULT_PROFILE_ID, { vertical: true });
    obsLocal.published(DEFAULT_PROFILE_ID, 'vertical');
    const res = await call('GET', `/api/v1/profiles/${DEFAULT_PROFILE_ID}/obs/local`, t.token(['status:read']), undefined, '198.51.100.4');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.inputs.vertical).toMatchObject({ fedBy: 'ctd-obs-server', publishing: true });
    expect(body.inputs.landscape).toMatchObject({ fedBy: null, publishing: false });
    expect(res.body).not.toContain(obsLocal.publishKey(DEFAULT_PROFILE_ID, 'vertical')!);
    expect((await call('GET', `/api/v1/profiles/${DEFAULT_PROFILE_ID}/obs/local`, t.token(['chat:read']))).statusCode).toBe(403);
  });

  it("a profile-limited token gets its own profile's media, and another profile's is forbidden", async () => {
    const p = t.services.repos.profiles.create({ name: 'Second', color: null });
    const token = t.token(['ingest:read'], 'limited', p.id);
    const own = await call('GET', '/api/v1/obs/local/media', token);
    expect(own.statusCode, own.body).toBe(200);
    expect((own.json() as ObsLocalMedia).feeds[0]!.path).toBe(`live/${p.slug}/landscape`);
    expect((await call('GET', `/api/v1/obs/local/media?profile=${DEFAULT_PROFILE_ID}`, token)).statusCode).toBe(403);
  });

  it('says so when RTSP is off', async () => {
    obsLocal.setRtsp({ enabled: false, port: null, reason: 'off for the test' });
    const m = (await call('GET', '/api/v1/obs/local/media', t.token(['ingest:read']))).json() as ObsLocalMedia;
    expect(m.rtsp).toEqual({ enabled: false, port: null, reason: 'off for the test' });
    expect(m.feeds.every((f) => f.url === null)).toBe(true);
  });
});
