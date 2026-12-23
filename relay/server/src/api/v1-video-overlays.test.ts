// Relay Max: GET /api/v1/video/overlays and the event video.overlays.changed, for the engine's own
// Overlay sources (docs/relay-pro/OBS.md → The engine's own Overlay source), on a Relay as main()
// builds it with the real loopback internal link and the engine's real built-in token. The overlay half
// is a small stand-in for its API, so what changes, and when it is down, is up to the test.
// THE ANSWER HOLDS KEYS, so every refusal is held here: a browser session, no token, any other token
// (with every scope there is, or the Studio's own built-in one), Relay's own port and the LAN port even
// with the right token, a token without the scope; and that no page, pairing or upgrade can give it.

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_SCOPES, BUILTIN_ONLY_SCOPES, type ApiScope } from '../../../shared/types.js';
import type { VideoOverlaysRenderResponse } from '../../../shared/video-overlays.js';
import { logBufferOf } from '../log-view.js';
import { ensureInternalToken } from '../studio/internal-link.js';
import { IDENTITY_HEADER } from '../studio/identity.js';
import { bindStudio, type Studio } from '../studio/index.js';
import { closeLinkRelays, linkRelay, type LinkRelay } from '../studio/obs-link-test-helpers.js';
import { overlayRenderOf } from '../studio/overlay-render.js';
import { waitFor } from '../studio/test-helpers.js';
import { UPGRADE_SCOPES } from './scope-upgrade.js';
import { PAIRING_SCOPES } from './pairing.js';
import { resolveTypes } from './filters.js';
import { EVENT_TYPES } from './types.js';

const PATH = '/video/overlays';

interface Doc {
  id: string;
  slug: string;
  rev: number;
  key: string;
  status: string;
  canvases: { canvas: string; width?: number; height?: number }[];
}

/** The overlay half: its list and its addresses, as its API gives them, and a state a test sets. */
class Half {
  docs: Doc[] = [];
  asked: string[] = [];
  status = { state: 'running', pid: 100, restarts: 0 };
  /** Every request answers this instead. */
  broken = 0;
  server = http.createServer((req, res) => {
    const p = (req.url ?? '').split('?')[0]!;
    this.asked.push(p);
    const q = new URL(req.url ?? '', 'http://half.invalid').searchParams;
    const answer = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (this.broken) return answer(this.broken, {});
    if (!req.headers[IDENTITY_HEADER]) return answer(401, {});
    if (p === '/api/v1/overlays') {
      const from = Number(q.get('cursor') ?? 0);
      const limit = Number(q.get('limit') ?? 50);
      const items = this.docs.slice(from, from + limit).map((d) => ({ id: d.id, slug: d.slug, rev: d.rev, status: d.status, template: { id: 'com.example.t', version: '1.0.0' }, settings: { rev: d.rev } }));
      return answer(200, { items, ...(from + limit < this.docs.length ? { next: String(from + limit) } : {}) });
    }
    const doc = this.docs.find((d) => p === `/api/v1/overlays/${d.id}/url`);
    if (!doc) return answer(404, {});
    // At the address people open, as the overlay half says it: never what the engine may be given.
    answer(200, { urls: doc.canvases.map((c, i) => ({ ...c, url: `https://overlay.example.com/o/${doc.slug}?key=${doc.key}${i ? `&canvas=${c.canvas}` : ''}` })) });
  });
  add(slug: string, over: Partial<Doc> = {}): Doc {
    const doc: Doc = { id: `ovl_${slug}`, slug, rev: 1, key: `key-of-${slug}-0123456789`, status: 'ok', canvases: [{ canvas: 'main', width: 1920, height: 1080 }], ...over };
    this.docs.push(doc);
    return doc;
  }
}

describe('Relay Max: what the engine\'s own Overlay sources draw from', () => {
  let r: LinkRelay;
  let half: Half;
  let port: number;
  let secret: string;
  const streams: AbortController[] = [];

  beforeAll(async () => {
    vi.stubEnv('STUDIO', 'off');
    r = await linkRelay({ RELAY_PRO_OBS: '1', LOG_LEVEL: 'debug' }); // so that the last test here reads a log with something in it
    r.childStarts();
    secret = r.secret();
    const signed = () => ({ [IDENTITY_HEADER]: 'signed' });
    half = new Half();
    await new Promise<void>((done) => half.server.listen(0, '127.0.0.1', done));
    port = (half.server.address() as AddressInfo).port;
    bindStudio(r.services, { config: { enabled: true, port }, identity: { headersFor: signed, headersForToken: signed }, status: () => ({ ...half.status }) } as unknown as Studio);
  }, 60_000);

  afterAll(async () => {
    overlayRenderOf(r.services)?.stop();
    await closeLinkRelays();
    half.server.closeAllConnections();
    await new Promise((done) => half.server.close(done));
  }, 60_000);

  beforeEach(() => {
    half.docs = [];
    half.asked = [];
    half.broken = 0;
    half.status = { ...half.status, state: 'running' };
  });
  afterEach(() => {
    for (const s of streams.splice(0)) s.abort();
  });

  const read = async () => {
    const res = await r.internal('GET', PATH, secret);
    expect(res.status, res.text).toBe(200);
    return (res.json() as VideoOverlaysRenderResponse).overlays;
  };

  it('the engine gets every overlay by id and name, each canvas at the overlay half\'s own port on this machine', async () => {
    half.add('lower-third', { canvases: [{ canvas: 'main', width: 1920, height: 1080 }, { canvas: 'tall', width: 1080, height: 1920 }] });
    half.add('old', { status: 'template-missing', canvases: [{ canvas: 'default' }] });
    const res = await fetch(`${r.internalUrl}${PATH}`, { headers: { authorization: `Bearer ${secret}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBeNull(); // no page of any origin may read it
    const at = `http://127.0.0.1:${port}/o`;
    expect(await res.json()).toEqual({
      overlays: [
        {
          id: 'ovl_lower-third',
          name: 'lower-third',
          problem: null,
          canvases: [
            { id: 'main', width: 1920, height: 1080, url: `${at}/lower-third?key=key-of-lower-third-0123456789` },
            { id: 'tall', width: 1080, height: 1920, url: `${at}/lower-third?key=key-of-lower-third-0123456789&canvas=tall` },
          ],
        },
        { id: 'ovl_old', name: 'old', problem: expect.stringContaining('template'), canvases: [{ id: 'default', width: null, height: null, url: `${at}/old?key=key-of-old-0123456789` }] },
      ],
    });
  });

  it('asked again, only the overlay that changed is read again', async () => {
    const a = half.add('a');
    half.add('b');
    await read();
    half.asked = [];
    a.key = 'a-new-key-of-a-0123456789';
    a.rev++;
    expect((await read())[0]!.canvases[0]!.url).toContain(a.key);
    expect(half.asked).toEqual(['/api/v1/overlays', '/api/v1/overlays/ovl_a/url']);
  });

  it('at most 500 overlays', async () => {
    for (let i = 0; i < 503; i++) half.add(`o${i}`);
    expect(await read()).toHaveLength(500);
  }, 30_000);

  it('REFUSED: a browser session, no token, a made-up one', async () => {
    half.add('a');
    for (const url of [`/api/v1${PATH}`, `${r.internalUrl}${PATH}`]) {
      for (const headers of [{}, r.login('admin'), { authorization: `Bearer ctd_pat_${'x'.repeat(43)}` }] as Record<string, string>[]) {
        const res = url.startsWith('http') ? await fetch(url, { headers }).then(async (x) => ({ status: x.status, text: await x.text() })) : await r.app.inject({ method: 'GET', url, headers }).then((x) => ({ status: x.statusCode, text: x.body }));
        expect(res.status, url).toBe(401);
        expect(res.text).not.toContain('key-of');
      }
    }
    // Not in the address either, where it would end up in logs.
    expect((await fetch(`${r.internalUrl}${PATH}?access_token=${secret}`)).status).toBe(401);
    expect(half.asked).toEqual([]);
  });

  it('REFUSED: any other token, on the internal link too: internal_only', async () => {
    half.add('a');
    const { repos } = r.services;
    const everything = repos.apiTokens.create({ name: 'Relay Max video (built in)', scopes: [...API_SCOPES, ...BUILTIN_ONLY_SCOPES], createdBy: 'admin', profileId: null }).secret;
    const { file } = ensureInternalToken({ repos, dataDir: r.dir });
    const studios = fs.readFileSync(path.resolve(file), 'utf8').trim();
    for (const [who, bearer] of [['a token with every scope and the same name', everything], ['the Studio\'s built-in token', studios]] as const) {
      for (const ask of [r.internal, r.outside]) {
        const res = await ask('GET', PATH, bearer);
        expect(res.status, who).toBe(403);
        expect(res.json(), who).toMatchObject({ code: 'internal_only' });
        expect(res.text).not.toContain('key-of');
      }
    }
    expect(half.asked).toEqual([]);
  });

  it('REFUSED: the engine\'s own token on Relay\'s own port: internal_only', async () => {
    half.add('a');
    const res = await r.outside('GET', PATH, secret);
    expect(res.status).toBe(403);
    expect(res.json()).toMatchObject({ code: 'internal_only' });
    expect(half.asked).toEqual([]);
  });

  it('REFUSED: the engine\'s own token without the scope', async () => {
    half.add('a');
    const { apiTokens } = r.services.repos;
    const token = apiTokens.verify(secret)!;
    expect(token.scopes).toContain('overlays:render');
    apiTokens.setScopes(token.id, token.scopes.filter((s) => s !== 'overlays:render'));
    try {
      const res = await r.internal('GET', PATH, secret);
      expect(res.status).toBe(403);
      expect(res.json()).toMatchObject({ code: 'missing_scope' });
      expect(half.asked).toEqual([]);
    } finally {
      apiTokens.setScopes(token.id, token.scopes);
    }
  });

  it('nobody can give the scope: not the Settings page, not pairing, not an upgrade', async () => {
    for (const list of [API_SCOPES, PAIRING_SCOPES, UPGRADE_SCOPES]) expect(list).not.toContain('overlays:render');
    const made = await r.app.inject({ method: 'POST', url: '/api/tokens', headers: r.login('admin'), payload: { name: 'Mine', scopes: ['status:read', 'overlays:render'] } });
    expect(made.statusCode, made.body).toBe(400);
    for (const scopes of [['overlays:render'], ['status:read', 'overlays:render']]) {
      const paired = await r.app.inject({ method: 'POST', url: '/api/v1/pairing', payload: { appName: 'An app', kind: 'ctd-obs-plugin', scopes } });
      expect(paired.statusCode, paired.body).toBe(scopes.length === 1 ? 400 : 201);
    }
    expect(r.services.pairings.list().map((p) => p.requestedScopes)).toEqual([['status:read']]); // left out of what an admin is asked
    const app = r.services.repos.apiTokens.create({ name: 'App', scopes: ['status:read'] as ApiScope[], createdBy: 'admin', profileId: null });
    const upgrade = await r.outside('POST', '/pairing/upgrade', app.secret, { scopes: ['overlays:render'] });
    expect(upgrade.status, upgrade.text).toBe(400);
    expect(r.services.repos.apiTokens.verify(app.secret)!.scopes).toEqual(['status:read']);
  });

  it('for everyone else there is no such event, and no such type to ask for', () => {
    expect(EVENT_TYPES).not.toContain('video.overlays.changed');
    expect(resolveTypes('video.*', [...API_SCOPES])).toMatchObject({ ok: false, status: 400, code: 'invalid' });
    const all = resolveTypes(undefined, [...API_SCOPES]);
    expect(all.ok && all.types.has('video.overlays.changed')).toBe(false);
    const engine = resolveTypes('video.*', ['overlays:render']);
    expect(engine.ok && [...engine.types]).toEqual(['video.overlays.changed', 'system.reset']);
  });

  it('the overlay half is off, restarting or broken: 503 in words, with the code the engine knows', async () => {
    half.add('a');
    for (const [state, broken] of [['restarting', 0], ['starting', 0], ['running', 500]] as const) {
      half.status = { ...half.status, state };
      half.broken = broken;
      const res = await r.internal('GET', PATH, secret);
      expect(res.status, state).toBe(503);
      const body = res.json() as { error: string; code: string };
      expect(body, state).toMatchObject({ code: 'overlays_unavailable', error: expect.stringMatching(/^Overlays .*\.$/) });
      expect(res.text).not.toMatch(/key=|127\.0\.0\.1|\/o\//);
    }
  });

  // -- the event ------------------------------------------------------------------------------------

  /** The engine's event stream: every video.overlays.changed it was sent. */
  async function listen(query = ''): Promise<{ data: unknown; raw: string }[]> {
    const stop = new AbortController();
    streams.push(stop);
    const res = await fetch(`${r.internalUrl}/events${query}`, { headers: { authorization: `Bearer ${secret}` }, signal: stop.signal });
    expect(res.status).toBe(200);
    const got: { data: unknown; raw: string }[] = [];
    void (async () => {
      let text = '';
      try {
        for await (const chunk of res.body!) {
          text += Buffer.from(chunk).toString('utf8');
          for (let at = text.indexOf('\n\n'); at >= 0; at = text.indexOf('\n\n')) {
            const frame = text.slice(0, at);
            text = text.slice(at + 2);
            if (frame.includes('event: video.overlays.changed')) got.push({ raw: frame, data: (JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { data: unknown }).data });
          }
        }
      } catch {
        // the test closed it
      }
    })();
    return got;
  }
  const settle = (ms = 1200) => new Promise((done) => setTimeout(done, ms));

  it('sent for a new key, another name, another size, one more and one less; with nothing in it', async () => {
    const a = half.add('a');
    await read();
    const got = await listen();
    let n = 0;
    const said = async (what: string, change: () => void) => {
      change();
      r.services.bus.emit('apps-changed'); // the overlay half says so to the hub
      n++;
      await waitFor(() => got.length >= n, 5000, `the event for ${what}`);
      await read();
      expect(got, what).toHaveLength(n);
    };
    await said('a new key', () => { a.key = 'rotated-key-0123456789'; a.rev++; });
    await said('another name', () => { a.slug = 'a-renamed'; a.rev++; });
    await said('another size', () => { a.canvases = [{ canvas: 'main', width: 1280, height: 720 }]; a.rev++; });
    await said('one more', () => void half.add('b'));
    await said('one less', () => void half.docs.pop());
    for (const e of got) {
      expect(e.data).toEqual({});
      expect(e.raw).not.toMatch(/key|\/o\/|127\.0\.0\.1|renamed/);
    }
    // A change of what it shows is not one of where it is drawn from.
    a.rev++;
    r.services.bus.emit('apps-changed');
    await settle();
    expect(got).toHaveLength(n);
  }, 40_000);

  it('sent for an overlay the hub was told nothing of, within a few seconds', async () => {
    const a = half.add('a');
    await read();
    const got = await listen('?types=video.overlays.changed');
    a.key = 'rotated-key-0123456789';
    a.rev++;
    await waitFor(() => got.length === 1, 8000, 'the event');
  }, 20_000);

  it('sent when the overlay half is back: after it was seen gone, after a restart nobody saw, and after the engine was told there is none', async () => {
    half.add('a');
    await read();
    const got = await listen();
    await settle(700);
    half.status = { ...half.status, state: 'restarting' };
    await settle(1200);
    expect(got).toHaveLength(0);
    half.status = { state: 'running', pid: 101, restarts: 1 };
    await waitFor(() => got.length === 1, 5000, 'the event after it was gone');
    half.status = { state: 'running', pid: 102, restarts: 2 };
    await waitFor(() => got.length === 2, 5000, 'the event after an unseen restart');
    half.broken = 500;
    expect((await r.internal('GET', PATH, secret)).status).toBe(503);
    await settle(); // looked at meanwhile, in vain
    expect(got).toHaveLength(2);
    half.broken = 0;
    await waitFor(() => got.length === 3, 5000, 'the event after a 503');
    await settle();
    expect(got).toHaveLength(3);
  }, 40_000);

  it('what changed while the engine was not listening is said when it listens again; with nobody listening nothing is read', async () => {
    const a = half.add('a');
    await read();
    half.asked = [];
    await settle(1500);
    expect(half.asked).toEqual([]);
    a.key = 'rotated-key-0123456789';
    a.rev++;
    const got = await listen();
    await waitFor(() => got.length === 1, 5000, 'the event');
  }, 20_000);

  it('no key is in what Relay keeps: not its log, not the audit trail', () => {
    const kept = `${logBufferOf(r.services)?.tail(5000).join('\n') ?? ''}\n${JSON.stringify(r.services.repos.audit.list({ limit: 500 }))}`;
    expect(kept).toContain("addresses could not be read now");
    expect(kept).not.toMatch(/key-of|rotated-key|[?&]key=/);
  });
});
