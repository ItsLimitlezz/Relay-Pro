// End to end: Relay's app (buildApp) with the real CTD Overlay as its supervised child, reached
// through Relay's port: the admin UI at /studio/, one sign-in (Relay Pro §2: Relay's sign-in asked
// for, then Overlay takes the Relay user, the first admin its owner, with no setup code of its own),
// /o/ at the root, Relay's /healthz reporting it, a killed Overlay restarted by itself, and the 502
// once it is stopped. Takes a few seconds (Overlay starts twice).
// SKIP_STUDIO_E2E=1 skips it; so does an Overlay that isn't beside Relay (../overlay).

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import type { AppConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { buildApp } from '../http/app.js';
import { createOrchestratorRegistry } from '../orchestrator/registry.js';
import { createPlatformRegistry } from '../platforms/registry.js';
import { createSecretBox } from '../security/secretbox.js';
import type { AppServices, Repos } from '../services.js';
import type { ApiScope } from '../../../shared/types.js';
import { SESSION_COOKIE } from '../../../shared/api.js';
import { createLanHandler } from '../api/lan.js';
import { createTunnelListener } from '../tunnel/listener.js';
import { bindStudio, createStudio, type Studio } from './index.js';
import { freePort, waitFor } from './test-helpers.js';

const OVERLAY_DIR = path.resolve(process.cwd(), '..', 'overlay');

/** A request with its path and Host exactly as written (fetch resolves dot segments and sets Host itself). */
function raw(port: number, p: string, opts: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      let body = '';
      res.on('data', (d) => {
        body += d;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}
const skip = process.env.SKIP_STUDIO_E2E === '1' || !fs.existsSync(path.join(OVERLAY_DIR, 'src', 'main.js'));

describe.skipIf(skip)('Studio end to end: Relay with the real Overlay', () => {
  let app: FastifyInstance;
  let studio: Studio;
  let url: string;
  let dataDir: string;
  let repos: Repos;
  const logLines: string[] = [];
  /** A Relay session cookie for a new user with this role. */
  const signIn = (username: string, role: 'admin' | 'operator'): string => {
    const user = repos.users.create({ username, passwordHash: 'x', role });
    return `${SESSION_COOKIE}=${repos.authSessions.create(user.id, { ip: null, userAgent: null }).token}`;
  };

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-studio-e2e-'));
    const port = await freePort();
    const sink = new Writable({
      write(chunk, _enc, done) {
        logLines.push(...String(chunk).split('\n').filter(Boolean));
        done();
      },
    });
    const secretBox = createSecretBox(crypto.randomBytes(32));
    repos = createRepos(openDatabase(':memory:'), secretBox);
    studio = createStudio({
      config: { dataDir, ffmpegBin: 'ffmpeg', logLevel: 'info' },
      log: pino({ level: 'info' }, sink),
      users: () => repos.users.list(),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, OVERLAY_DIR, OVERLAY_PORT: String(port), SKP_STORE: 'json' },
      supervisor: { readyIntervalMs: 100, backoff: { initialMs: 200, maxMs: 1000, resetAfterMs: 60_000 } },
    });

    const config = { tlsMode: 'off', version: '1.2.3', webPort: 8443, httpPort: 8080, trustProxy: false, rtmpPort: 1935, dataDir } as AppConfig;
    const services = {
      config,
      log: silentLog,
      bus: new EventBus(),
      repos,
      secretBox,
      tls: { mode: 'off', status: () => ({ fingerprint256: null }) },
      chat: { recent: () => [], overlayToken: vi.fn(async () => 'T'.repeat(43)), rotateOverlayToken: vi.fn(), profileForOverlayToken: vi.fn(async () => null), attach: vi.fn() },
      platforms: createPlatformRegistry(),
      media: { feeds: () => [], ingestKeys: async () => ({}), appName: 'live' },
      apps: { list: () => [], get: () => null },
      pairings: { list: () => [] },
      browser: {},
      pushes: {},
      appSettings: () => ({ publicBaseUrl: '', ingestHost: '', disconnectGraceSec: 15 }),
      publicBaseUrl: () => 'http://localhost:8443',
    } as unknown as AppServices;
    services.orchestrators = createOrchestratorRegistry(services);
    bindStudio(services, studio);
    app = await buildApp(services, null);
    await app.listen({ host: '127.0.0.1', port: 0 });
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    studio.start();
    await waitFor(() => studio.status().state === 'running', 30_000, 'Overlay to run');
  }, 60_000);

  afterAll(async () => {
    await studio?.stop();
    await app?.close();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('asks for Relay\'s sign-in, then serves the admin UI and Overlay\'s API as the Relay user, the first admin the owner', async () => {
    // Signed out of Relay: a page load goes to Relay's sign-in, an API call gets Relay's 401.
    const page = await fetch(`${url}/studio/`, { redirect: 'manual', headers: { accept: 'text/html' } });
    expect(page.status).toBe(302);
    expect(page.headers.get('location')).toBe('/login?next=%2Fstudio%2F');
    const signedOut = await fetch(`${url}/studio/api/v1/system/health`);
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ error: 'Not logged in', code: 'unauthenticated' });
    // Overlay announced no setup code of its own (managed mode): Relay's is the only one.
    expect(logLines.some((l) => /setup code/i.test(l))).toBe(false);

    const owner = signIn('Juan', 'admin');
    const index = await fetch(`${url}/studio/`, { headers: { cookie: owner } });
    expect(index.status).toBe(200);
    const html = await index.text();
    // The admin UI's page: it names no product until its script has drawn Relay Pro's header.
    expect(html).toContain('<title>Loading…</title>');
    expect(html).not.toContain('<title>CTD Overlay</title>');
    expect(html).toContain('src="ui/app.js"');
    // Overlay's own admin headers, not Relay's.
    expect(index.headers.get('content-security-policy')).toContain("frame-src 'self'");
    const appJs = await fetch(`${url}/studio/ui/app.js`, { headers: { cookie: owner } });
    expect(appJs.status).toBe(200);
    expect(appJs.headers.get('content-type')).toMatch(/^text\/javascript/);

    // No second sign-in: Overlay takes the Relay user, the one who set Relay Pro up as its owner.
    const session = await fetch(`${url}/studio/api/v1/auth/session`, { headers: { cookie: owner } });
    expect(session.status).toBe(200);
    const me = (await session.json()) as { via: string; role: string; managed: boolean; csrf: string; user: { username: string } };
    expect(me).toMatchObject({ via: 'relay', role: 'owner', managed: true, user: { username: 'juan' } });
    expect((await fetch(`${url}/studio/api/v1/system/health`, { headers: { cookie: owner } })).status).toBe(200);
    expect(await (await fetch(`${url}/studio/api/v1/setup`, { headers: { cookie: owner } })).json()).toEqual({ needed: false });

    // Another admin is an admin, an operator an operator.
    const admin = await (await fetch(`${url}/studio/api/v1/auth/session`, { headers: { cookie: signIn('sam', 'admin') } })).json();
    expect(admin).toMatchObject({ via: 'relay', role: 'admin' });
    const operator = await (await fetch(`${url}/studio/api/v1/auth/session`, { headers: { cookie: signIn('alex', 'operator') } })).json();
    expect(operator).toMatchObject({ via: 'relay', role: 'operator' });

    // A change needs Overlay's CSRF header (derived from the Relay session).
    const prefs = (headers: Record<string, string>) => fetch(`${url}/studio/api/v1/auth/preferences`, { method: 'PUT', headers: { cookie: owner, origin: url, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ theme: 'dark' }) });
    expect((await prefs({})).status).toBe(403);
    expect((await prefs({ 'x-skp-csrf': me.csrf })).status).toBe(200);
    // A cross-site page can't use the session through Relay: Overlay refuses its Origin.
    expect((await prefs({ 'x-skp-csrf': me.csrf, origin: 'https://evil.example' })).status).toBe(403);

    // A client's own identity header never gets through: an operator claiming to be someone else
    // is still the operator, and nobody signed in gets nothing.
    const opCookie = signIn('lee', 'operator');
    const forged = await fetch(`${url}/studio/api/v1/auth/session`, { headers: { cookie: opCookie, 'x-relaypro-identity': 'v1.e30.AAAA' } });
    expect(await forged.json()).toMatchObject({ role: 'operator', user: { username: 'lee' } });
    expect((await fetch(`${url}/studio/api/v1/users`, { headers: { 'x-relaypro-identity': 'v1.e30.AAAA' } })).status).toBe(401);

    // The secret Overlay checks with: Relay's file, 0600.
    expect(fs.statSync(studio.identity.file).mode & 0o777).toBe(0o600);
  });

  it('Overlay\'s own cookies come through Relay as it sent them, and Relay\'s session is still the person\'s afterwards', async () => {
    // What Overlay sets behind Relay (managed mode): nothing on a page or an API call, and on its
    // own sign-out the cookie of its own session, cleared. Never Relay's.
    const cookie = signIn('cleo', 'admin');
    const port = Number(new URL(url).port);
    const seen: string[] = [];
    const ask = async (p: string, opts: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string } = {}) => {
      const res = await raw(port, p, { ...opts, headers: { cookie, ...opts.headers } });
      seen.push(...(res.headers['set-cookie'] ?? []));
      return res;
    };
    expect((await ask('/studio/', { headers: { accept: 'text/html' } })).status).toBe(200);
    const session = await ask('/studio/api/v1/auth/session');
    expect(session.status).toBe(200);
    expect(seen).toEqual([]);
    const { csrf } = JSON.parse(session.body) as { csrf: string };

    const out = await ask('/studio/api/v1/auth/logout', { method: 'POST', headers: { origin: url, 'x-skp-csrf': csrf, 'content-type': 'application/json' }, body: '{}' });
    expect(out.status, out.body).toBe(200);
    // Overlay's own cookie, exactly as Overlay builds it for this scheme (overlay/src/auth/index.js:
    // clearCookie; over HTTPS it is the __Host- one): not dropped, not rewritten.
    expect(out.headers['set-cookie']).toEqual(['skp_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0']);
    expect(seen.some((line) => /ctd_session/i.test(line))).toBe(false);

    // Signing out of Overlay did not sign the person out of Relay, and the Studio still takes them.
    const me = await raw(port, '/api/auth/me', { headers: { cookie } });
    expect(me.status).toBe(200);
    expect(JSON.parse(me.body)).toMatchObject({ user: { username: 'cleo' } });
    expect(JSON.parse((await ask('/studio/api/v1/auth/session')).body)).toMatchObject({ via: 'relay', role: 'admin', user: { username: 'cleo' } });
    // A cookie of Overlay's own that the browser still holds goes to Overlay as before; Relay's does not.
    expect((await ask('/studio/api/v1/system/health', { headers: { cookie: `${cookie}; skp_session=stale` } })).status).toBe(200);
  });

  it('through the Cloudflare tunnel: the Studio saves; an Overlay token from the internet meets Overlay\'s LAN-only rule; a made-up one reaches no sign-in', async () => {
    const tunnel = createTunnelListener({ port: 0, handler: () => createLanHandler(app), log: pino({ level: 'silent' }) });
    const tport = await tunnel.listen();
    try {
      const host = 'relay.example.com'; // the tunnel's hostname: cloudflared passes it on, over plain HTTP
      const cookie = signIn('tess', 'admin');
      const viaTunnel = (method: string, p: string, headers: http.OutgoingHttpHeaders = {}, body?: string) => raw(tport, p, { method, headers: { host, ...headers }, body });
      const session = await viaTunnel('GET', '/studio/api/v1/auth/session', { cookie });
      expect(session.status, session.body).toBe(200);
      const { csrf } = JSON.parse(session.body) as { csrf: string };
      // The browser is on https://relay.example.com: its Origin is Relay's own there, so a change saves.
      const saved = await viaTunnel('PUT', '/studio/api/v1/auth/preferences', { cookie, origin: `https://${host}`, 'x-skp-csrf': csrf, 'content-type': 'application/json' }, JSON.stringify({ theme: 'light' }));
      expect(saved.status, saved.body).toBe(200);
      // Another site's page still can't.
      const evil = await viaTunnel('PUT', '/studio/api/v1/auth/preferences', { cookie, origin: 'https://evil.example', 'x-skp-csrf': csrf, 'content-type': 'application/json' }, JSON.stringify({ theme: 'dark' }));
      expect(evil.status).toBe(403);

      // An Overlay token works from the LAN, but a tunnel visitor is the internet to Overlay: with
      // no Cloudflare header (Relay's stand-in address) or a reserved one, Overlay's 403.
      const made = await raw(Number(new URL(url).port), '/studio/api/v1/tokens', { method: 'POST', headers: { cookie, 'x-skp-csrf': csrf, origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Stream Deck', scopes: ['overlays:read'] }) });
      expect(made.status, made.body).toBe(201);
      const bearer = { authorization: `Bearer ${(JSON.parse(made.body) as { token: string }).token}` };
      expect((await fetch(`${url}/studio/api/v1/overlays`, { headers: bearer })).status).toBe(200);
      for (const cf of [{}, { 'cf-connecting-ip': '240.0.0.1' }, { 'cf-connecting-ip': '0.0.0.0' }, { 'cf-connecting-ip': '198.51.100.7' }]) {
        const res = await viaTunnel('GET', '/studio/api/v1/overlays', { ...bearer, ...cf });
        expect(res.status, JSON.stringify(cf)).toBe(403);
        expect(res.body).toMatch(/local network only/);
      }
      // A made-up token gets nowhere near Overlay's sign-in or setup.
      for (const p of ['/studio/api/v1/auth/login', '/studio/api/v1/setup']) {
        const res = await viaTunnel('POST', p, { authorization: 'Bearer skp_pat_made-up', 'content-type': 'application/json' }, JSON.stringify({ username: 'juan', password: 'x'.repeat(16) }));
        expect(res.status, p).toBe(401);
        expect(JSON.parse(res.body), p).toEqual({ error: 'Not logged in', code: 'unauthenticated' });
      }
    } finally {
      await tunnel.close();
    }
  });

  it('the admin UI keeps its security headers on a path that only looks like an overlay page\'s, on Overlay\'s port and through Relay', async () => {
    const cookie = signIn('ivy', 'operator');
    const relayPort = Number(new URL(url).port);
    for (const [port, p, headers] of [
      [studio.config.port, '/o/%2e%2e/', {}],
      [studio.config.port, '/sdk/%2E%2E/', {}],
      [relayPort, '/studio/o/%2e%2e/', { cookie }],
    ] as const) {
      const res = await raw(port, p, { headers });
      expect(res.status, p).toBe(200);
      // The admin UI's page (its app script), not an overlay page.
      expect(res.body, p).toContain('<script type="module" src="ui/app.js" blocking="render"></script>');
      expect(res.body, p).toContain('<title>Loading…</title>');
      expect(res.headers['content-security-policy'], p).toContain("frame-ancestors 'none'");
    }
  });

  it('the Studio\'s API is part of Relay\'s: /api/v1/studio with a Relay token, each scope to its own', async () => {
    const make = (scopes: ApiScope[], profileId: string | null = null) => repos.apiTokens.create({ name: `Tool ${scopes.join(' ')}`.slice(0, 60), scopes, createdBy: 'Juan', profileId }).secret;
    const call = (secret: string | null, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
      fetch(`${url}/api/v1/studio${path}`, {
        method: init.method ?? 'GET',
        headers: { ...(secret ? { authorization: `Bearer ${secret}` } : {}), ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...init.headers },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    const read = make(['studio:read']);
    const write = make(['studio:write']);
    const admin = make(['studio:admin']);
    const counter = signIn('counter', 'admin');
    const users = async () => ((await (await fetch(`${url}/studio/api/v1/users`, { headers: { cookie: counter } })).json()) as { items?: unknown[] }).items?.length;

    // Reads: any of the three, with Relay's CORS for apps in a browser, nothing of a session.
    for (const secret of [read, write, admin]) {
      const res = await call(secret, '/overlays', { headers: { origin: 'https://tool.example.com', cookie: 'x=1' } });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ items: [] });
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    // Changes: not with read; with write a show, and no CSRF token to fetch first; templates and media are admin's.
    const refused = await call(read, '/shows', { method: 'POST', body: { name: 'Friday', date: '2026-12-25', timezone: 'America/Toronto', overlays: [] } });
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([403, 'missing_scope']);
    const made = await call(write, '/shows', { method: 'POST', body: { name: 'Friday', date: '2026-12-25', timezone: 'America/Toronto', overlays: [] } });
    expect([made.status, await made.clone().text()]).toEqual([201, expect.stringContaining('Friday')]);
    const show = (await made.json()) as { id: string };
    expect((await call(write, `/shows/${show.id}`, { method: 'PATCH', body: { name: 'Saturday' } })).status).toBe(200);
    expect((await call(read, '/connections')).status).toBe(403);
    expect((await call(write, '/connections')).status).toBe(403);
    expect((await call(admin, '/connections')).status).toBe(200);

    // Never the accounts, the sign-in, the set-up or the tokens, however the path is written.
    for (const path of ['/users', '/tokens', '/auth/session', '/setup', '/openapi.json', '/%75sers', '/x/../users', '/x/%2e%2e/users', '/']) {
      expect([path, (await call(admin, path)).status]).toEqual([path, 404]);
    }
    for (const path of ['/users', '/tokens', '/auth/preferences']) expect((await call(admin, path, { method: 'POST', body: {} })).status).toBe(404);
    // Not out of the Studio's API by a dot path either: those are Relay's own routes, with their own scopes.
    expect((await call(admin, '/../status')).status).toBe(403);

    // No token, a made-up one, one of the Studio's, one without the scope, one for a single profile, and a session alone.
    expect((await call(null, '/overlays')).status).toBe(401);
    expect((await call(`ctd_pat_${'x'.repeat(43)}`, '/overlays')).status).toBe(401);
    expect((await call(`skp_pat_${'x'.repeat(43)}`, '/overlays')).status).toBe(401);
    expect((await call(make(['status:read']), '/overlays')).status).toBe(403);
    expect((await call(make(['studio:admin'], 'default'), '/overlays')).status).toBe(403);
    expect((await fetch(`${url}/api/v1/studio/overlays`, { headers: { cookie: signIn('browser', 'admin') } })).status).toBe(401);
    // A header made up by the client says nothing, with a token or without.
    expect((await call(read, '/connections', { headers: { 'x-relaypro-identity': 'v1.e30.x' } })).status).toBe(403);
    // A Relay token is still not one of Overlay's at Overlay's own address.
    expect((await fetch(`${url}/studio/api/v1/overlays`, { headers: { authorization: `Bearer ${admin}` } })).status).toBe(401);

    // No account was made for a token, and the log and Overlay's audit never have its secret.
    const before = await users();
    await call(make(['studio:admin']), '/overlays');
    expect(await users()).toBe(before);
    expect(logLines.join('\n')).not.toMatch(/ctd_pat_[A-Za-z0-9]{8}/);

    // What a refusal names is a scope that can be ticked here; the limit it lives under is Relay's.
    const setup = await call(write, '/connections');
    expect(((await setup.json()) as { detail: string }).detail).toContain('studio:admin');
    expect(setup.headers.get('ratelimit-remaining')).toBeNull();

    // Event streams: five open per token, Relay's and the Studio's together; a closed one frees its place.
    const viewer = make(['studio:read', 'status:read']);
    const open = async (path: string) => {
      const stop = new AbortController();
      const res = await fetch(`${url}/api/v1${path}`, { headers: { authorization: `Bearer ${viewer}` }, signal: stop.signal });
      return { status: res.status, res, stop };
    };
    const streams = [await open('/events'), ...(await Promise.all([1, 2, 3, 4].map(() => open('/studio/events'))))];
    expect(streams.map((s) => s.status)).toEqual([200, 200, 200, 200, 200]);
    const sixth = await open('/studio/events');
    expect([sixth.status, sixth.res.headers.get('retry-after'), ((await sixth.res.json()) as { code: string }).code]).toEqual([429, '30', 'rate_limited']);
    expect((await open('/events')).status).toBe(429);
    streams[4]!.stop.abort();
    let freed = 0;
    for (let i = 0; i < 50 && freed !== 200; i++) {
      const again = await open('/studio/events');
      freed = again.status;
      again.stop.abort();
      if (freed !== 200) await new Promise((r) => setTimeout(r, 100));
    }
    expect(freed).toBe(200);
    for (const s of streams) s.stop.abort();
    // A HEAD of the stream takes a place too (the Studio never answers it), so nobody can fill the way to the Studio with them.
    const heads = make(['studio:read']);
    const held = Array.from({ length: 5 }, () => new AbortController());
    for (const h of held) void fetch(`${url}/api/v1/studio/events`, { method: 'HEAD', headers: { authorization: `Bearer ${heads}` }, signal: h.signal }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    expect((await call(heads, '/events', { method: 'HEAD' })).status).toBe(429);
    for (const h of held) h.abort();

    // The audit log is for people; an address too long to sign is said as that; a browser's cookie beside a token changes nothing.
    expect((await call(admin, '/system/audit')).status).toBe(403);
    expect((await call(read, `/overlays?x=${'a'.repeat(3000)}`)).status).toBe(414);
    expect((await call(write, `/shows/${show.id}`, { method: 'PATCH', body: { name: 'Sunday' }, headers: { cookie: signIn('beside', 'admin') } })).status).toBe(200);

    // One document for all of it, open to anyone as it always was.
    const doc = (await (await fetch(`${url}/api/v1/openapi.json`)).json()) as { paths: Record<string, unknown> };
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(['/status', '/studio/overlays', '/studio/shows/{ref}']));
    expect(Object.keys(doc.paths).filter((p) => /^\/studio\/(users|tokens|auth|setup)/.test(p))).toEqual([]);

    // Revoked: refused at once.
    repos.apiTokens.delete(repos.apiTokens.list().find((t) => t.name === 'Tool studio:read')!.id);
    expect((await call(read, '/overlays')).status).toBe(401);
  });

  it('serves /o/ at the root, and Relay\'s /healthz says the Studio runs', async () => {
    // Overlay's own answer for an overlay page without its key (it never says which exist).
    const page = await fetch(`${url}/o/nothing-here`);
    expect(page.status).toBe(401);
    expect(page.headers.get('access-control-allow-origin')).toBe('*');
    expect(page.headers.get('content-type')).toMatch(/problem\+json/);
    expect(await (await fetch(`${url}/healthz`)).json()).toEqual({ ok: true, version: '1.2.3', studio: 'running' });
  });

  it('a killed Overlay is restarted by itself; once stopped, Relay answers 502', async () => {
    const { pid } = studio.status();
    process.kill(pid!, 'SIGKILL');
    await waitFor(() => studio.status().restarts === 1 && studio.status().state === 'running', 30_000, 'Overlay to run again');
    expect(studio.status().pid).not.toBe(pid);
    expect(studio.status().lastExit).toMatchObject({ signal: 'SIGKILL' });
    expect((await fetch(`${url}/studio/`, { headers: { cookie: signIn('kim', 'operator') } })).status).toBe(200);

    await studio.stop();
    expect(studio.status().state).toBe('stopped');
    const down = await fetch(`${url}/studio/api/v1/system/health`, { headers: { cookie: signIn('lou', 'operator') } });
    expect(down.status).toBe(502);
    expect(await down.json()).toMatchObject({ code: 'studio_unavailable', studio: { state: 'stopped' } });
    // Relay itself carries on.
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });
});
