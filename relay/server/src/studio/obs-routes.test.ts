// RELAY MAX, lane R2: the /obs/ proxy on a Fastify app with Relay's helmet and
// @fastify/websocket, against a stand-in CTD OBS Web that checks Relay's identity header the way CTD
// OBS must (verifyIdentity, audience 'ctd-obs', its own secret). What the proxy knows of CTD OBS is
// R1's own service (createObs through startTestObs: its web port, state and key). Covered: routing (prefix kept),
// who gets in (admin/operator/viewer/signed out), header stripping, replay, audience mix-up (both
// ways, and against Overlay's own verifier), path traversal and smuggled paths, oversized requests,
// cross-site requests, Server-Sent Events and WebSockets (both ended with the session), and the 503
// when CTD OBS is off, not installed or down.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import helmet from '@fastify/helmet';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { silentLog } from '../api/test-helpers.js';
import type { User } from '../../../shared/types.js';
import type { AppServices, AuthSessionRecord } from '../services.js';
import { createObsIdentity, createStudioIdentity, IDENTITY_HEADER, OBS_AUDIENCE, OVERLAY_AUDIENCE, signIdentity, verifyIdentity, type IdentityClaims } from './identity.js';
import { OBS_MAX_BODY_BYTES } from './obs-proxy.js';
import obsRoutes, { obsTarget, setObsProxyLimits, setObsRecheckMs, smugglesPath } from './obs-routes.js';
import { bindObs, createObs, type Obs } from './obs.js';
import { startTestObs, type TestObs } from './obs-test-helpers.js';
import { freePort, waitFor } from './test-helpers.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-'));
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const OWNER: User = { id: 'u-owner', username: 'Juan', role: 'admin', totpEnabled: false, createdAt: '2026-01-01T00:00:00.000Z', lastLoginAt: null };
const OPERATOR: User = { id: 'u-op', username: 'alex', role: 'operator', totpEnabled: false, createdAt: '2025-12-01T00:00:00.000Z', lastLoginAt: null };
// Relay has no viewer role today; one added later must not get CTD OBS by default.
const VIEWER = { id: 'u-viewer', username: 'vic', role: 'viewer', totpEnabled: false, createdAt: '2026-03-01T00:00:00.000Z', lastLoginAt: null } as unknown as User;
const USERS = [OPERATOR, OWNER, VIEWER];
const sessionOf = (u: User): AuthSessionRecord => ({ id: `hash-of-${u.id}`, userId: u.id, csrfToken: 'relay-csrf', createdAt: '', lastSeenAt: '', expiresAt: '', ip: null, userAgent: null });

// --- the stand-in CTD OBS Web -------------------------------------------------------------------

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  bytes: number;
  identity: ReturnType<typeof verifyIdentity>;
}

// Where R1's supervisor writes CTD OBS's key under this DATA_DIR, and nowhere else.
const OBS_SECRET_FILE = path.join(tmpDir, 'obs-config', 'relay-identity.key');
const OVERLAY_SECRET_FILE = path.join(tmpDir, 'overlay-config', 'relay-identity.key');
const seen: Seen[] = [];
const obsSeenJti = new Map<string, number>();
let upstream: http.Server;
let upstreamPort: number;
/** TCP connections the stand-in CTD OBS Web has accepted: "nothing reached the child" is this not moving. */
let upstreamConnections = 0;
/** The headers of each upgrade request the stand-in got. */
const upgradesSeen: http.IncomingHttpHeaders[] = [];
let wss: WebSocketServer;
let releaseSse: (() => void) | null = null;
let sseClosed = false;

// What a CTD OBS Web with a bug (or one taken over) might set: Relay's own session cookie, spelled
// every way a browser would still store under that name, beside cookies that are its own business.
const CHILD_COOKIES = ['ctd_session=evil; Path=/', ' ctd_session = evil2; Path=/obs; HttpOnly', 'ctd_session=; Max-Age=0; Path=/', '=ctd_session=nameless', 'obs_pref=dark; Path=/obs', 'CTD_SESSION=another-name', 'xctd_session=also-another'];
const OWN_COOKIES = ['obs_pref=dark; Path=/obs', 'CTD_SESSION=another-name', 'xctd_session=also-another'];

const obsSecret = (): Buffer => Buffer.from(fs.readFileSync(OBS_SECRET_FILE, 'utf8').trim(), 'hex');
const check = (req: http.IncomingMessage) => verifyIdentity(req.headers[IDENTITY_HEADER], { secret: obsSecret(), audience: OBS_AUDIENCE, method: req.method ?? '', path: req.url ?? '', seen: obsSeenJti });

beforeAll(async () => {
  wss = new WebSocketServer({ noServer: true });
  wss.on('headers', (headers: string[]) => {
    for (const c of CHILD_COOKIES) headers.push(`Set-Cookie: ${c}`);
  });
  upstream = http.createServer((req, res) => {
    const identity = check(req);
    if (req.url === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('event: hello\ndata: one\n\n');
      req.on('close', () => {
        sseClosed = true;
      });
      releaseSse = () => {
        res.write('event: hello\ndata: two\n\n');
        res.end();
      };
      return;
    }
    if (req.url === '/cookies') {
      res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': CHILD_COOKIES });
      res.end('cookies');
      return;
    }
    let bytes = 0;
    req.on('data', (c: Buffer) => {
      bytes += c.length;
    });
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, bytes, identity });
      res.writeHead('claims' in identity ? 200 : 401, { 'content-type': 'application/json', 'content-security-policy': "default-src 'self'" });
      res.end(JSON.stringify({ url: req.url, bytes, identity }));
    });
  });
  upstream.on('upgrade', (req, socket, head) => {
    upgradesSeen.push(req.headers);
    const identity = check(req);
    if (!('claims' in identity) || req.url !== '/ws') {
      socket.end(`HTTP/1.1 401 Unauthorized\r\ncontent-type: text/plain\r\n${CHILD_COOKIES.map((c) => `Set-Cookie: ${c}\r\n`).join('')}content-length: 6\r\n\r\nrefuse`);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.send(JSON.stringify({ hello: identity.claims.name, role: identity.claims.role, aud: identity.claims.aud }));
      ws.on('message', (m) => ws.send(`echo:${String(m)}`));
    });
  });
  upstream.on('connection', () => {
    upstreamConnections++;
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  upstreamPort = (upstream.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const c of wss.clients) c.terminate();
  wss.close();
  upstream.closeAllConnections();
  await new Promise((r) => upstream.close(r));
});

afterEach(() => {
  seen.length = 0;
  upgradesSeen.length = 0;
});

// --- Relay, with a stand-in for its auth plugin --------------------------------------------------

interface RelayOptions {
  /** false: no CTD OBS bound (not installed). */
  bind?: boolean;
  /** false: CTD OBS is switched off. */
  on?: boolean;
  /** How long the supervisor waits before it restarts a child that exited (default: a minute). */
  restartMs?: number;
  port?: number;
  alive?: () => boolean;
  role?: () => string;
  /** Relay's own web UI page, as http/app.ts hands it to these routes (null: this Relay serves no web UI). */
  webPage?: () => string | null;
}

/** The session cookie value names the user (the stand-in's "session token"). */
async function relay(opts: RelayOptions = {}): Promise<{ app: FastifyInstance; url: string; obs: Obs | null; child: TestObs | null }> {
  const alive = opts.alive ?? (() => true);
  const userById = (id: string): User | null => {
    const u = USERS.find((x) => x.id === id) ?? null;
    return u && opts.role && u.id === OWNER.id ? ({ ...u, role: opts.role() } as User) : u;
  };
  const repos = {
    authSessions: { peek: (token: string) => (alive() && userById(token) ? sessionOf(userById(token)!) : null), touch: () => null },
    users: { get: userById, list: () => USERS },
  };
  const services = { log: silentLog, repos } as unknown as AppServices;
  let child: TestObs | null = null;
  if (opts.bind !== false) {
    child = await startTestObs({ dataDir: tmpDir, webPort: opts.port ?? upstreamPort, users: () => USERS, on: opts.on, restartMs: opts.restartMs });
    expect(child.identityFile).toBe(OBS_SECRET_FILE);
    bindObs(services, child.obs);
  }
  const obs = child?.obs ?? null;
  const app = Fastify({ bodyLimit: 1024 * 1024 });
  app.addHook('onClose', async () => obs?.stop());
  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], frameAncestors: ["'none'"] } } });
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });
  app.decorateRequest('user', null);
  app.decorateRequest('authSession', null);
  app.addHook('onRequest', async (req) => {
    const token = /(?:^|;\s*)ctd_session=([^;]+)/.exec(String(req.headers.cookie ?? ''))?.[1];
    (req as unknown as { cookies: Record<string, string> }).cookies = token ? { ctd_session: token } : {};
    const u = token && alive() ? userById(token) : null;
    if (u) {
      req.user = u;
      req.authSession = sessionOf(u);
    }
  });
  app.get('/api/own', async () => ({ relay: true }));
  // As a page of Relay always carries them (helmet, in http/app.ts): they must still be there on Relay's own page at /obs/.
  app.addHook('onRequest', async (_req, reply) => {
    reply.raw.setHeader('content-security-policy', "default-src 'self';frame-ancestors 'none'");
    reply.raw.setHeader('x-frame-options', 'DENY');
  });
  await app.register(obsRoutes, { services, webPage: opts.webPage } as never);
  await app.listen({ host: '127.0.0.1', port: 0 });
  return { app, url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, obs, child };
}

const as = (u: User): string => `ctd_session=${u.id}`;

function raw(base: string, p: string, opts: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string | Buffer; chunks?: Buffer[] } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: p, method: opts.method ?? 'GET', headers: opts.headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => {
        body += d;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      res.on('error', reject);
    });
    req.on('error', (err) => {
      // A server that answers early and closes may reset the rest of a big upload.
      if ((err as NodeJS.ErrnoException).code === 'EPIPE' || (err as NodeJS.ErrnoException).code === 'ECONNRESET') return;
      reject(err);
    });
    if (opts.chunks) {
      for (const c of opts.chunks) req.write(c);
      req.end();
    } else req.end(opts.body);
  });
}

function wsOpen(url: string, headers: Record<string, string>): Promise<{ ws: WebSocket; first: string } | { status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once('message', (m) => resolve({ ws, first: String(m) }));
    ws.once('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d) => {
        body += d;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    ws.once('error', reject);
  });
}

/** A WebSocket upgrade sent as written (no client-side path clean-up, any method, a body if asked); resolves with the whole answer. */
function rawUpgrade(base: string, target: string, headers: Record<string, string>, opts: { method?: string; body?: string } = {}): Promise<string> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const s = net.connect(Number(u.port), u.hostname, () => {
      const lines = [`${opts.method ?? 'GET'} ${target} HTTP/1.1`, `host: ${u.host}`, 'connection: Upgrade', 'upgrade: websocket', 'sec-websocket-version: 13', `sec-websocket-key: ${crypto.randomBytes(16).toString('base64')}`];
      for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
      s.write(`${lines.join('\r\n')}\r\n\r\n${opts.body ?? ''}`);
    });
    let buf = '';
    s.on('data', (d) => {
      buf += d;
    });
    s.on('end', () => resolve(buf));
    s.on('error', reject);
  });
}

/** A WebSocket upgrade sent as written that is expected to open: resolves with the answer's head (the socket is then closed). */
function rawUpgradeOpen(base: string, target: string, headers: Record<string, string>): Promise<string> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const s = net.connect(Number(u.port), u.hostname, () => {
      const lines = [`GET ${target} HTTP/1.1`, `host: ${u.host}`, 'connection: Upgrade', 'upgrade: websocket', 'sec-websocket-version: 13', `sec-websocket-key: ${crypto.randomBytes(16).toString('base64')}`];
      for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
      s.write(`${lines.join('\r\n')}\r\n\r\n`);
    });
    let buf = '';
    const done = (): void => {
      s.destroy();
      resolve(buf);
    };
    s.on('data', (d) => {
      buf += d;
      if (buf.includes('\r\n\r\n')) done();
    });
    s.on('end', done);
    s.on('error', reject);
  });
}

// --- tests ---------------------------------------------------------------------------------------

describe('/obs/ proxy', () => {
  let app: FastifyInstance;
  let url: string;
  beforeAll(async () => {
    ({ app, url } = await relay());
  });
  afterAll(async () => {
    await app.close();
  });

  it('forwards /obs/… with the prefix stripped (X-Forwarded-Prefix: /obs), and /obs redirects to /obs/', async () => {
    const res = await raw(url, '/obs/api/scenes?x=1', { headers: { cookie: as(OWNER) } });
    expect(res.status).toBe(200);
    expect(seen[0]!.url).toBe('/api/scenes?x=1');
    expect(seen[0]!.headers['x-forwarded-prefix']).toBe('/obs');
    expect(seen[0]!.headers.host).toBe(`127.0.0.1:${upstreamPort}`);
    const bare = await raw(url, '/obs?a=b', { headers: { cookie: as(OWNER) } });
    expect(bare.status).toBe(308);
    expect(bare.headers.location).toBe('/obs/?a=b');
    expect(JSON.parse((await raw(url, '/api/own')).body)).toEqual({ relay: true });
  });

  it('signs who is asking for audience ctd-obs: admin → admin, operator → operator, for this request only', async () => {
    await raw(url, '/obs/api/x', { method: 'DELETE', headers: { cookie: as(OWNER), origin: url } });
    await raw(url, '/obs/', { headers: { cookie: as(OPERATOR) } });
    const [a, b] = seen as [Seen, Seen];
    expect('claims' in a.identity && a.identity.claims).toMatchObject({ aud: 'ctd-obs', uid: OWNER.id, name: 'Juan', role: 'admin', owner: true, m: 'DELETE', p: '/api/x' });
    expect('claims' in b.identity && b.identity.claims).toMatchObject({ aud: 'ctd-obs', uid: OPERATOR.id, role: 'operator', owner: false, m: 'GET', p: '/' });
    // The session hash is CTD OBS's own, not the session id, and not Overlay's.
    const sid = 'claims' in a.identity ? a.identity.claims.sid : '';
    expect(sid).not.toContain('hash-of');
    const overlaySid = crypto.createHash('sha256').update(`relay-pro-studio:hash-of-${OWNER.id}`).digest('base64url').slice(0, 32);
    expect(sid).not.toBe(overlaySid);
  });

  it('signed out: a page load goes to Relay\'s sign-in, anything else 401; a viewer gets 403; CTD OBS never sees them', async () => {
    const page = await raw(url, '/obs/scenes?tab=1', { headers: { accept: 'text/html' } });
    expect(page.status).toBe(302);
    expect(page.headers.location).toBe(`/login?next=${encodeURIComponent('/obs/scenes?tab=1')}`);
    const api = await raw(url, '/obs/api/x');
    expect(api.status).toBe(401);
    expect(JSON.parse(api.body)).toEqual({ error: 'Not logged in', code: 'unauthenticated' });
    // A bearer token is no way in either.
    expect((await raw(url, '/obs/api/x', { headers: { authorization: 'Bearer anything' } })).status).toBe(401);
    const viewer = await raw(url, '/obs/api/x', { headers: { cookie: as(VIEWER) } });
    expect(viewer.status).toBe(403);
    expect(JSON.parse(viewer.body).code).toBe('forbidden');
    const viewerPage = await raw(url, '/obs/', { headers: { cookie: as(VIEWER), accept: 'text/html' } });
    expect(viewerPage.status).toBe(403);
    expect(viewerPage.headers['content-type']).toContain('text/html');
    expect(viewerPage.body).toContain('No access to the Switcher');
    expect(viewerPage.body).toContain('Back to Relay Max');
    // The product in the tab, as on every other page, with its icon (which the page's policy lets through).
    expect(viewerPage.body).toContain('<title>No access to the Switcher · Relay Max</title>');
    expect(viewerPage.body).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
    expect(viewerPage.headers['content-security-policy']).toContain("img-src 'self'");
    expect(viewerPage.body).not.toMatch(/CTD OBS|CTD Relay|Relay Pro/);
    expect(seen).toHaveLength(0);
  });

  it('strips the client\'s identity, x-ctd-*, Authorization, Relay\'s cookie and forwarding headers; adds a fresh identity', async () => {
    // Even a header validly signed with CTD OBS's secret (say, one seen before) never passes through.
    const forged = signIdentity(obsSecret(), { v: 1, uid: 'u-owner', name: 'Juan', role: 'admin', owner: true, sid: 'x'.repeat(32), iat: Date.now(), exp: Date.now() + 30_000, jti: 'f'.repeat(22), m: 'GET', p: '/obs/api/h' }, OBS_AUDIENCE);
    const res = await raw(url, '/obs/api/h', {
      headers: {
        cookie: `${as(OPERATOR)}; obs_pref=dark`,
        'x-relaypro-identity': forged,
        'X-RelayPro-Other': 'x',
        'x-ctd-obs-role': 'admin',
        authorization: 'Bearer obs-token',
        'x-forwarded-for': '198.51.100.66',
        'x-forwarded-host': 'evil.example',
        'x-forwarded-prefix': '/elsewhere',
        forwarded: 'for=198.51.100.66',
        'x-real-ip': '198.51.100.66',
        via: '1.1 evil',
        'x-custom': 'kept',
        connection: 'keep-alive, x-custom, authorization, cookie',
      },
    });
    expect(res.status).toBe(200);
    const h = seen.at(-1)!.headers;
    expect(h[IDENTITY_HEADER]).not.toBe(forged);
    expect('claims' in seen.at(-1)!.identity && seen.at(-1)!.identity).toMatchObject({ claims: { uid: OPERATOR.id, role: 'operator' } });
    expect(h['x-relaypro-other']).toBeUndefined();
    expect(h['x-ctd-obs-role']).toBeUndefined();
    expect(h.authorization).toBeUndefined();
    expect(h.cookie).toBe('obs_pref=dark');
    expect(h['x-forwarded-for']).toBe('127.0.0.1');
    expect(h['x-forwarded-host']).toBe(new URL(url).host);
    expect(h['x-forwarded-prefix']).toBe('/obs');
    expect(h.forwarded).toBeUndefined();
    expect(h['x-real-ip']).toBeUndefined();
    expect(h.via).toBeUndefined();
    // Connection may drop a hop-by-hop header, never an end-to-end one.
    expect(h['x-custom']).toBeUndefined();
  });

  it('the child cannot set Relay\'s session cookie: not on an answer, not on a WebSocket\'s 101, not on its refusal of one', async () => {
    const res = await raw(url, '/obs/cookies', { headers: { cookie: as(OWNER) } });
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie']).toEqual(OWN_COOKIES);
    const setCookies = (answer: string): string[] => answer.split('\r\n\r\n')[0]!.split('\r\n').filter((l) => /^set-cookie:/i.test(l)).map((l) => l.slice(l.indexOf(':') + 1).trim());
    const opened = await rawUpgradeOpen(url, '/obs/ws', { cookie: as(OWNER), origin: url });
    expect(opened).toMatch(/^HTTP\/1\.1 101 /);
    expect(setCookies(opened)).toEqual(OWN_COOKIES);
    const refusedByChild = await rawUpgrade(url, '/obs/not-a-socket', { cookie: as(OWNER), origin: url });
    expect(refusedByChild).toMatch(/^HTTP\/1\.1 401 /);
    expect(setCookies(refusedByChild)).toEqual(OWN_COOKIES);
  });

  it('who the client is reaches CTD OBS Web in X-Forwarded-For only: not in the headers Cloudflare names a visitor in', async () => {
    const claims = { 'cf-connecting-ip': '198.51.100.66', 'CF-Connecting-IPv6': '::1', 'cf-pseudo-ipv4': '198.51.100.66', 'true-client-ip': '198.51.100.66' };
    await raw(url, '/obs/api/h', { headers: { cookie: as(OWNER), ...claims } });
    const open = await wsOpen(`${url.replace('http', 'ws')}/obs/ws`, { cookie: as(OWNER), origin: url, ...claims });
    if (!('ws' in open)) throw new Error(`no websocket: ${open.status} ${open.body}`);
    open.ws.terminate();
    for (const h of [seen.at(-1)!.headers, upgradesSeen.at(-1)!]) {
      expect(h['x-forwarded-for']).toBe('127.0.0.1');
      for (const name of Object.keys(claims)) expect(h[name.toLowerCase()], name).toBeUndefined();
    }
  });

  it('a header CTD OBS has seen is refused when replayed, and for any other request', async () => {
    await raw(url, '/obs/api/once', { headers: { cookie: as(OWNER) } });
    const header = seen.at(-1)!.headers[IDENTITY_HEADER];
    const verify = (method: string, p: string) => verifyIdentity(header, { secret: obsSecret(), audience: OBS_AUDIENCE, method, path: p, seen: obsSeenJti });
    expect(verify('GET', '/api/once')).toEqual({ refused: 'replayed' });
    expect(verify('POST', '/api/once')).toEqual({ refused: 'another-request' });
    expect(verify('GET', '/api/other')).toEqual({ refused: 'another-request' });
    // Signed for the path as CTD OBS gets it: never the public /obs/… one.
    expect(verify('GET', '/obs/api/once')).toEqual({ refused: 'another-request' });
    // Sent back through Relay, it is stripped and CTD OBS gets a new one (another jti).
    await raw(url, '/obs/api/once', { headers: { cookie: as(OWNER), [IDENTITY_HEADER]: String(header) } });
    expect(seen.at(-1)!.identity).toMatchObject({ claims: { uid: OWNER.id } });
    expect(seen.at(-1)!.headers[IDENTITY_HEADER]).not.toBe(header);
    // And it expires: 30 s later it is no good even for a server that keeps no jti.
    expect(verifyIdentity(header, { secret: obsSecret(), audience: OBS_AUDIENCE, method: 'GET', path: '/api/once', now: Date.now() + 61_000 })).toEqual({ refused: 'expired' });
  });

  it('resolves dot segments, refuses a path that leaves /obs/ (404) or smuggles one (400)', async () => {
    expect((await raw(url, '/obs/a/../b', { headers: { cookie: as(OWNER) } })).body).toContain('"url":"/b"');
    for (const p of ['/obs/../api/own', '/obs/%2e%2e/api/own', '/obs/./../healthz', '/obs/%2E%2E/%2e%2e/etc/passwd']) {
      const res = await raw(url, p, { headers: { cookie: as(OWNER) } });
      expect(res.status, p).toBe(404);
    }
    for (const p of ['/obs/a/..%2f..%2fhealthz', '/obs/a%2F..%2F..%2Fapi', '/obs/a/..%5c..%5capi', '/obs/a%00b', '/obs/a\\..\\b']) {
      const res = await raw(url, p, { headers: { cookie: as(OWNER) } });
      expect(res.status, p).toBe(400);
      expect(JSON.parse(res.body).code, p).toBe('bad_path');
    }
    expect(seen).toHaveLength(1);
  });

  it('refuses an empty path segment (400): //host/x is another path to a server that reads its target as a URL', async () => {
    // As CTD OBS Web's stand-in (R5) reads it: new URL('//evil.example/whoami', base).pathname is '/whoami'.
    expect(new URL('//evil.example/whoami', 'http://stub.invalid').pathname).toBe('/whoami');
    for (const p of ['/obs//evil.example/whoami', '/obs//whoami', '/obs/a//b', '/obs/a/..//b', '/obs///']) {
      const res = await raw(url, p, { headers: { cookie: as(OWNER) } });
      expect(res.status, p).toBe(400);
      expect(JSON.parse(res.body).code, p).toBe('bad_path');
    }
    expect(await rawUpgrade(url, '/obs//evil.example/ws', { cookie: as(OWNER), origin: url })).toMatch(/^HTTP\/1\.1 400 /);
    // Nothing of it reached CTD OBS Web; a query may still hold what it likes.
    expect(seen).toHaveLength(0);
    expect((await raw(url, '/obs/api/x?next=//a//b', { headers: { cookie: as(OWNER) } })).status).toBe(200);
    expect(seen.at(-1)!.url).toBe('/api/x?next=//a//b');
  });

  it('refuses oversized requests: a long address (414), a big declared body or a big chunked one (413), huge headers (431)', async () => {
    const long = await raw(url, `/obs/${'a'.repeat(2100)}`, { headers: { cookie: as(OWNER) } });
    expect(long.status).toBe(414);
    const declared = await raw(url, '/obs/api/upload', { method: 'POST', headers: { cookie: as(OWNER), origin: url, 'content-length': OBS_MAX_BODY_BYTES + 1 } });
    expect(declared.status).toBe(413);
    expect(JSON.parse(declared.body).code).toBe('too_large');
    const chunk = Buffer.alloc(1024 * 1024, 1);
    const chunked = await raw(url, '/obs/api/upload', { method: 'POST', headers: { cookie: as(OWNER), origin: url, 'transfer-encoding': 'chunked' }, chunks: Array.from({ length: OBS_MAX_BODY_BYTES / chunk.length + 2 }, () => chunk) });
    expect(chunked.status).toBe(413);
    expect(seen.filter((s) => s.url === '/api/upload')).toHaveLength(0);
    // Under the limit, a body over Relay's own 1 MiB limit streams through.
    const ok = await raw(url, '/obs/api/upload', { method: 'POST', headers: { cookie: as(OWNER), origin: url }, body: Buffer.alloc(2 * 1024 * 1024, 1) });
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body).bytes).toBe(2 * 1024 * 1024);
    const headers = await raw(url, '/obs/api/x', { headers: { cookie: as(OWNER), 'x-big': 'h'.repeat(20_000) } });
    expect(headers.status).toBe(431);
  });

  it.each(['GET', 'HEAD', 'DELETE', 'OPTIONS', 'POST'])('a chunked body on %s stays that request\'s body: it never reaches the child as a second request', async (method) => {
    const hidden = 'POST /hidden HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: 192.0.2.9\r\nContent-Length: 0\r\n\r\n';
    for (const path of ['/obs/api/x']) {
      seen.length = 0;
      await new Promise<void>((resolve, reject) => {
        const req = http.request(`${url}${path}`, { method, agent: false, headers: { cookie: as(OWNER), origin: url, 'transfer-encoding': 'chunked' } }, (res) => {
          res.resume();
          res.on('end', resolve);
        });
        req.on('error', reject);
        req.write(hidden);
        req.end();
      });
      // Another request over the same pooled connection: nothing was left on it.
      await raw(url, path, { headers: { cookie: as(OWNER) } });
      expect(seen.map((s) => s.url), path).not.toContain('/hidden');
      expect(seen.map((s) => [s.method, s.bytes]), path).toEqual([[method, hidden.length], ['GET', 0]]);
    }
  });

  it('refuses a cross-site change: a foreign Origin or Sec-Fetch-Site: cross-site (reads are fine)', async () => {
    const foreign = await raw(url, '/obs/api/x', { method: 'POST', headers: { cookie: as(OWNER), origin: 'https://evil.example', 'content-length': 0 } });
    expect(foreign.status).toBe(403);
    expect(JSON.parse(foreign.body).code).toBe('origin');
    const site = await raw(url, '/obs/api/x', { method: 'POST', headers: { cookie: as(OWNER), 'sec-fetch-site': 'cross-site', 'content-length': 0 } });
    expect(site.status).toBe(403);
    expect(seen).toHaveLength(0);
    const own = await raw(url, '/obs/api/x', { method: 'POST', headers: { cookie: as(OWNER), origin: url, 'content-length': 0 } });
    expect(own.status).toBe(200);
    expect(seen.at(-1)!.headers.origin).toBe(`http://127.0.0.1:${upstreamPort}`);
  });

  it('streams Server-Sent Events as they come', async () => {
    sseClosed = false;
    const res = await fetch(`${url}/obs/events`, { headers: { cookie: as(OWNER) } });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain('data: one');
    releaseSse!();
    let rest = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain('data: two');
  });

  it('forwards a WebSocket with a fresh identity; signed-out, viewer and cross-site upgrades are refused', async () => {
    const wsUrl = url.replace('http', 'ws');
    const open = await wsOpen(`${wsUrl}/obs/ws`, { cookie: as(OPERATOR), origin: url });
    if (!('ws' in open)) throw new Error(`no websocket: ${open.status} ${open.body}`);
    expect(JSON.parse(open.first)).toEqual({ hello: 'alex', role: 'operator', aud: 'ctd-obs' });
    const echoed = new Promise<string>((r) => open.ws.once('message', (m) => r(String(m))));
    open.ws.send('ping');
    expect(await echoed).toBe('echo:ping');
    open.ws.close();

    expect(await wsOpen(`${wsUrl}/obs/ws`, { origin: url })).toMatchObject({ status: 401 });
    expect(await wsOpen(`${wsUrl}/obs/ws`, { cookie: as(VIEWER), origin: url })).toMatchObject({ status: 403 });
    expect(await wsOpen(`${wsUrl}/obs/ws`, { cookie: as(OWNER), origin: 'https://evil.example' })).toMatchObject({ status: 403 });
    expect(await wsOpen(`${wsUrl}/obs/ws`, { cookie: as(OWNER) })).toMatchObject({ status: 403 });
    // (A WebSocket client resolves dot segments itself: sent raw.)
    expect(await rawUpgrade(url, '/obs/../api/own', { cookie: as(OWNER), origin: url })).toMatch(/^HTTP\/1\.1 404 /);
    expect(await rawUpgrade(url, '/obs/a/..%2f..%2fapi', { cookie: as(OWNER), origin: url })).toMatch(/^HTTP\/1\.1 400 /);
    // CTD OBS Web's own refusal comes back as it is.
    expect(await wsOpen(`${wsUrl}/obs/not-a-socket`, { cookie: as(OWNER), origin: url })).toMatchObject({ status: 401, body: 'refuse' });
  });
});

describe('/obs/ WebSocket upgrades: what reaches CTD OBS Web, what never does, and what ends a tunnel', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** A CTD OBS Web that answers upgrades as the test says, and counts its connections. */
  async function oddUpstream(onUpgrade: (req: http.IncomingMessage, socket: Duplex) => void): Promise<{ port: number; open: () => number; connections: () => number; close: () => Promise<void> }> {
    const sockets = new Set<net.Socket>();
    let connections = 0;
    const server = http.createServer((_req, res) => res.end('ok'));
    server.on('connection', (s) => {
      connections++;
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
    server.on('upgrade', (req, socket) => {
      // Read (and drop) what comes, so that the other end closing is seen here.
      socket.on('error', () => socket.destroy());
      socket.on('end', () => socket.destroy());
      socket.resume();
      onUpgrade(req, socket);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
      port: (server.address() as AddressInfo).port,
      open: () => sockets.size,
      connections: () => connections,
      close: async () => {
        for (const s of sockets) s.destroy();
        await new Promise((r) => server.close(r));
      },
    };
  }

  it('the upgrade request is cleaned like any other: no session cookie, no client identity, no forwarding headers; signed for GET', async () => {
    const { app, url } = await relay();
    try {
      const forged = signIdentity(obsSecret(), { v: 1, uid: 'u-owner', name: 'Juan', role: 'admin', owner: true, sid: 'x'.repeat(32), iat: Date.now(), exp: Date.now() + 30_000, jti: 'g'.repeat(22), m: 'GET', p: '/ws' }, OBS_AUDIENCE);
      const open = await wsOpen(`${url.replace('http', 'ws')}/obs/ws`, {
        cookie: `${as(OPERATOR)}; obs_pref=dark`,
        origin: url,
        'x-relaypro-identity': forged,
        'X-RelayPro-Other': 'x',
        'x-ctd-obs-role': 'admin',
        authorization: 'Bearer obs-token',
        'x-forwarded-for': '198.51.100.66',
        'x-forwarded-host': 'evil.example',
        'x-forwarded-proto': 'gopher',
        'x-forwarded-prefix': '/elsewhere',
        forwarded: 'for=198.51.100.66',
        'x-real-ip': '198.51.100.66',
        via: '1.1 evil',
      });
      if (!('ws' in open)) throw new Error(`no websocket: ${open.status} ${open.body}`);
      // The forged admin header was not what CTD OBS Web verified: it is the operator who asked.
      expect(JSON.parse(open.first)).toEqual({ hello: 'alex', role: 'operator', aud: 'ctd-obs' });
      open.ws.terminate();
      const h = upgradesSeen.at(-1)!;
      expect(h[IDENTITY_HEADER]).not.toBe(forged);
      expect(JSON.parse(Buffer.from(String(h[IDENTITY_HEADER]).split('.')[1]!, 'base64url').toString())).toMatchObject({ aud: 'ctd-obs', uid: OPERATOR.id, role: 'operator', m: 'GET', p: '/ws' });
      expect(h.cookie).toBe('obs_pref=dark');
      expect(h['x-relaypro-other']).toBeUndefined();
      expect(h['x-ctd-obs-role']).toBeUndefined();
      expect(h.authorization).toBeUndefined();
      expect(h['x-forwarded-for']).toBe('127.0.0.1');
      expect(h['x-forwarded-host']).toBe(new URL(url).host);
      expect(h['x-forwarded-proto']).toBe('http');
      expect(h['x-forwarded-prefix']).toBe('/obs');
      expect(h.forwarded).toBeUndefined();
      expect(h['x-real-ip']).toBeUndefined();
      expect(h.via).toBeUndefined();
      expect(h.host).toBe(`127.0.0.1:${upstreamPort}`);
      expect(h.origin).toBe(`http://127.0.0.1:${upstreamPort}`);
      expect(String(h.connection).toLowerCase()).toBe('upgrade');
      expect(h.upgrade).toBe('websocket');
    } finally {
      await app.close();
    }
  });

  it('an upgrade that is not a GET (405) or says it carries a body (400) is refused before CTD OBS Web hears of it', async () => {
    const { app, url } = await relay();
    try {
      const before = upstreamConnections;
      const who = { cookie: as(OWNER), origin: url };
      expect(await rawUpgrade(url, '/obs/ws', who, { method: 'POST' })).toMatch(/^HTTP\/1\.1 405 /);
      expect(await rawUpgrade(url, '/obs/ws', who, { method: 'DELETE' })).toMatch(/^HTTP\/1\.1 405 /);
      const withBody = await rawUpgrade(url, '/obs/ws', { ...who, 'content-length': '5' }, { body: 'hello' });
      expect(withBody).toMatch(/^HTTP\/1\.1 400 /);
      expect(withBody).toContain('"code":"bad_request"');
      expect(await rawUpgrade(url, '/obs/ws', { ...who, 'transfer-encoding': 'chunked' }, { body: '5\r\nhello\r\n0\r\n\r\n' })).toMatch(/^HTTP\/1\.1 400 /);
      expect(upgradesSeen).toHaveLength(0);
      expect(upstreamConnections).toBe(before);
      // A plain one still opens (Content-Length: 0 says there is no body).
      const ok = await rawUpgradeOpen(url, '/obs/ws', { ...who, 'content-length': '0' });
      expect(ok).toMatch(/^HTTP\/1\.1 101 /);
      expect(upgradesSeen.at(-1)!['content-length']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('a CTD OBS Web that takes the connection and never answers the upgrade: 502 after the handshake timeout, and its connection is closed', async () => {
    const silent = await oddUpstream(() => {});
    setObsProxyLimits({ handshakeTimeoutMs: 150 });
    const { app, url } = await relay({ port: silent.port });
    try {
      const t0 = Date.now();
      const got = await wsOpen(`${url.replace('http', 'ws')}/obs/ws`, { cookie: as(OWNER), origin: url });
      expect(got).toMatchObject({ status: 502 });
      expect(JSON.parse((got as { body: string }).body)).toMatchObject({ code: 'obs_unavailable' });
      expect(Date.now() - t0).toBeLessThan(3000);
      expect(silent.connections()).toBe(1);
      await waitFor(() => silent.open() === 0, 2000, 'the upstream connection to close');
    } finally {
      setObsProxyLimits({});
      await app.close();
      await silent.close();
    }
  });

  it('a refusal from CTD OBS Web is passed back within limits: 64 KiB of it, and the upstream connection is not kept', async () => {
    // It answers without upgrading, says more than anyone needs, and leaves its connection open.
    const big = 'x'.repeat(1024 * 1024);
    const chatty = await oddUpstream((_req, socket) => {
      socket.write(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nset-cookie: obs_pref=dark\r\ncontent-length: ${big.length}\r\n\r\n${big}`);
    });
    const { app, url } = await relay({ port: chatty.port });
    try {
      const got = await rawUpgrade(url, '/obs/ws', { cookie: as(OWNER), origin: url });
      expect(got).toMatch(/^HTTP\/1\.1 403 /);
      expect(got).toContain('content-length: 65536');
      expect(got.length).toBeLessThan(66_000);
      await waitFor(() => chatty.open() === 0, 2000, 'the upstream connection to close');
    } finally {
      await app.close();
      await chatty.close();
    }
  });

  it('at most the limit of WebSockets are open through the proxy at once: one more gets 503 obs_busy until one closes', async () => {
    setObsProxyLimits({ maxTunnels: 2 });
    const { app, url } = await relay();
    const wsUrl = `${url.replace('http', 'ws')}/obs/ws`;
    const who = { cookie: as(OWNER), origin: url };
    const opened: WebSocket[] = [];
    try {
      for (let i = 0; i < 2; i++) {
        const open = await wsOpen(wsUrl, who);
        if (!('ws' in open)) throw new Error(`no websocket: ${open.status} ${open.body}`);
        opened.push(open.ws);
      }
      const before = upstreamConnections;
      const third = await wsOpen(wsUrl, who);
      expect(third).toMatchObject({ status: 503 });
      expect(JSON.parse((third as { body: string }).body)).toMatchObject({ code: 'obs_busy' });
      expect(upstreamConnections).toBe(before);
      // Plain requests are not counted with them.
      expect((await raw(url, '/obs/api/x', { headers: { cookie: as(OWNER) } })).status).toBe(200);
      opened.pop()!.terminate();
      // Once the proxy has seen that one close, there is room again.
      let again: Awaited<ReturnType<typeof wsOpen>> = third;
      for (let i = 0; i < 100 && !('ws' in again); i++) {
        await sleep(20);
        again = await wsOpen(wsUrl, who);
      }
      if (!('ws' in again)) throw new Error('no room for another WebSocket after one closed');
      opened.push(again.ws);
    } finally {
      setObsProxyLimits({});
      for (const ws of opened) ws.terminate();
      await app.close();
    }
  });

  it('a tunnel ends when either side closes it', async () => {
    const { app, url } = await relay();
    const wsUrl = `${url.replace('http', 'ws')}/obs/ws`;
    try {
      // The client goes away: CTD OBS Web's socket closes.
      const a = await wsOpen(wsUrl, { cookie: as(OWNER), origin: url });
      if (!('ws' in a)) throw new Error('no websocket');
      expect(wss.clients.size).toBe(1);
      a.ws.terminate();
      await waitFor(() => wss.clients.size === 0, 2000, 'the upstream socket to close');
      // CTD OBS Web goes away: the client's socket closes.
      const b = await wsOpen(wsUrl, { cookie: as(OWNER), origin: url });
      if (!('ws' in b)) throw new Error('no websocket');
      let closed = false;
      b.ws.on('close', () => {
        closed = true;
      });
      b.ws.on('error', () => {});
      for (const c of wss.clients) c.terminate();
      await waitFor(() => closed, 2000, 'the client socket to close');
    } finally {
      await app.close();
    }
  });

  it('Relay closing ends open tunnels and event streams: app.close() does not wait for them', async () => {
    const { app, url } = await relay();
    sseClosed = false;
    const res = await fetch(`${url}/obs/events`, { headers: { cookie: as(OWNER) } });
    const reader = res.body!.getReader();
    await reader.read();
    const open = await wsOpen(`${url.replace('http', 'ws')}/obs/ws`, { cookie: as(OWNER), origin: url });
    if (!('ws' in open)) throw new Error('no websocket');
    let wsClosed = false;
    open.ws.on('close', () => {
      wsClosed = true;
    });
    open.ws.on('error', () => {});
    const closing = app.close();
    try {
      const done = await Promise.race([closing.then(() => 'closed'), sleep(3000).then(() => 'still waiting')]);
      expect(done).toBe('closed');
      await waitFor(() => wsClosed && sseClosed, 2000, 'the tunnel and the stream to end');
    } finally {
      open.ws.terminate();
      releaseSse?.();
      releaseSse = null;
      await reader.cancel().catch(() => undefined);
      await closing;
    }
  });
});

describe('/obs/ and a CTD OBS Web that does not answer, or a client that does not finish', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let server: http.Server;
  let port: number;
  const sockets = new Set<net.Socket>();

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/never') return; // takes the request and says nothing
      if (req.url === '/stream') {
        // An answer that has begun: silent for longer than the timeout, then goes on.
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: one\n\n');
        setTimeout(() => res.end('data: two\n\n'), 500);
        return;
      }
      let bytes = 0;
      req.on('data', (c: Buffer) => {
        bytes += c.length;
      });
      req.on('end', () => res.end(String(bytes)));
    });
    server.on('connection', (s) => {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    setObsProxyLimits({ responseTimeoutMs: 200 });
  });
  afterAll(async () => {
    setObsProxyLimits({});
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  it('no answer within the time: 502 obs_unavailable, and the request to CTD OBS Web is given up', async () => {
    const { app, url } = await relay({ port });
    try {
      const t0 = Date.now();
      const res = await raw(url, '/obs/never', { headers: { cookie: as(OWNER) } });
      expect(res.status).toBe(502);
      expect(JSON.parse(res.body)).toMatchObject({ code: 'obs_unavailable', obs: { state: 'running' } });
      expect(JSON.parse(res.body).error).toContain('not answering');
      expect(Date.now() - t0).toBeLessThan(3000);
      await waitFor(() => sockets.size === 0, 2000, 'the upstream connection to close');
      // Relay's own routes were never waiting on it.
      expect(JSON.parse((await raw(url, '/api/own')).body)).toEqual({ relay: true });
    } finally {
      await app.close();
    }
  });

  it('an answer that has begun is not timed: a stream may be silent for longer', async () => {
    const { app, url } = await relay({ port });
    try {
      const res = await raw(url, '/obs/stream', { headers: { cookie: as(OWNER) } });
      expect(res.status).toBe(200);
      expect(res.body).toBe('data: one\n\ndata: two\n\n');
    } finally {
      await app.close();
    }
  });

  it('a body that keeps coming is not cut, however long it takes; one that stops is: 408', async () => {
    const { app, url } = await relay({ port });
    const u = new URL(url);
    const upload = (gapsMs: number[], finish: boolean): Promise<{ status: number; body: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request({ host: u.hostname, port: u.port, path: '/obs/upload', method: 'POST', headers: { cookie: as(OWNER), origin: url, 'content-length': 4 * (gapsMs.length + 1) }, agent: false }, (res) => {
          let body = '';
          res.on('data', (d) => {
            body += d;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        });
        req.on('error', (err) => {
          if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET' && (err as NodeJS.ErrnoException).code !== 'EPIPE') reject(err);
        });
        void (async () => {
          req.write('aaaa');
          for (const gap of gapsMs) {
            await sleep(gap);
            if (!finish && gap === gapsMs.at(-1)) return; // the last part never comes
            req.write('bbbb');
          }
          req.end();
        })();
      });
    try {
      // 480 ms in all, never 200 ms without a byte.
      expect(await upload([120, 120, 120, 120], true)).toEqual({ status: 200, body: '20' });
      const stalled = await upload([50, 60_000], false);
      expect(stalled.status).toBe(408);
      expect(JSON.parse(stalled.body)).toMatchObject({ code: 'request_timeout' });
    } finally {
      await app.close();
    }
  });
});

describe('/obs/ streams end with the session', () => {
  it('an event stream and a WebSocket end once the Relay session does, or the role changes', async () => {
    setObsRecheckMs(50);
    let alive = true;
    let role = 'admin';
    const { app, url } = await relay({ alive: () => alive, role: () => role });
    try {
      sseClosed = false;
      const res = await fetch(`${url}/obs/events`, { headers: { cookie: as(OWNER) } });
      const reader = res.body!.getReader();
      await reader.read();
      const open = await wsOpen(`${url.replace('http', 'ws')}/obs/ws`, { cookie: as(OWNER), origin: url });
      if (!('ws' in open)) throw new Error('no websocket');
      let wsClosed = false;
      open.ws.on('close', () => {
        wsClosed = true;
      });
      await new Promise((r) => setTimeout(r, 200));
      expect(sseClosed).toBe(false);
      expect(wsClosed).toBe(false);
      role = 'operator'; // demoted: what CTD OBS was told is no longer true
      await waitFor(() => sseClosed && wsClosed, 5000, 'streams to end');
      await reader.read().catch(() => undefined);
      alive = false;
      expect((await raw(url, '/obs/api/x', { headers: { cookie: as(OWNER) } })).status).toBe(401);
    } finally {
      setObsRecheckMs(30_000);
      releaseSse = null;
      await app.close();
    }
  });
});

describe('/obs/ when CTD OBS is off (503) or down (502)', () => {
  it('not installed (nothing bound) or turned off: 503 obs_disabled, as a page for a browser', async () => {
    for (const opts of [{ bind: false }, { on: false }] as RelayOptions[]) {
      const { app, url } = await relay(opts);
      try {
        const api = await raw(url, '/obs/api/x', { headers: { cookie: as(OWNER) } });
        expect(api.status).toBe(503);
        expect(JSON.parse(api.body)).toMatchObject({ code: 'obs_disabled' });
        const page = await raw(url, '/obs/', { headers: { cookie: as(OWNER), accept: 'text/html' } });
        expect(page.status).toBe(503);
        expect(page.headers['content-type']).toContain('text/html');
        expect(page.body).toContain('Video is turned off');
        expect(page.body).not.toMatch(/CTD OBS|CTD Relay/);
        // CTD OBS is what feeds the show it runs: neither answer says streaming is not affected.
        expect(page.body).not.toMatch(/not affected/i);
        expect(JSON.parse(api.body).error).not.toMatch(/not affected/i);
        expect(page.headers['content-security-policy']).toContain("default-src 'none'");
        // Relay's look (the Night tokens), with the code behind <details>.
        expect(page.body).toContain('background:#04070c');
        expect(page.body).toMatch(/<details><summary>Details<\/summary>.*obs_disabled/s);
        // Still: signed out is 401, not a peek at the state.
        expect((await raw(url, '/obs/api/x')).status).toBe(401);
    expect(await wsOpen(`${url.replace('http', 'ws')}/obs/ws`, { cookie: as(OWNER), origin: url })).toMatchObject({ status: 503 });
      } finally {
        await app.close();
      }
    }
  });

  it('down (its port closed): 502 obs_unavailable with its state and Retry-After, for requests and WebSockets', async () => {
    const { app, url, child } = await relay({ port: await freePort() });
    try {
      // Running as far as the supervisor knows, but nothing answers on its port.
      const dead = await raw(url, '/obs/api/x', { headers: { cookie: as(OWNER) } });
      expect(dead.status).toBe(502);
      expect(JSON.parse(dead.body)).toMatchObject({ code: 'obs_unavailable', obs: { state: 'running' } });
      expect(JSON.parse(dead.body).error).toContain('not answering');
      await child!.crash();
      const api = await raw(url, '/obs/api/x', { method: 'POST', headers: { cookie: as(OWNER), origin: url }, body: 'x'.repeat(10) });
      expect(api.status).toBe(502);
      expect(api.headers['retry-after']).toBe('5');
      expect(JSON.parse(api.body)).toMatchObject({ code: 'obs_unavailable', obs: { state: 'restarting', restarts: 0 } });
      const page = await raw(url, '/obs/', { headers: { cookie: as(OWNER), accept: 'text/html' } });
      expect(page.status).toBe(502);
      expect(page.body).toContain('restarting');
      // CTD OBS down is the feed down: it says so, and never that streaming is not affected.
      for (const text of [page.body, JSON.parse(api.body).error as string, JSON.parse(dead.body).error as string]) {
        expect(text).not.toMatch(/not affected/i);
        expect(text).toContain('A show it feeds has no picture until it is back; Relay itself keeps running.');
        expect(text).not.toMatch(/CTD OBS|CTD Relay/);
      }
      expect(await wsOpen(`${url.replace('http', 'ws')}/obs/ws`, { cookie: as(OWNER), origin: url })).toMatchObject({ status: 502 });
    } finally {
      await app.close();
    }
  });

  it('with Relay\'s web UI: a person loading /obs/ gets Relay\'s own page there, with the honest status and Relay\'s page headers; scripts get JSON as ever', async () => {
    const WEB = '<!doctype html><html><head><meta name="relay-edition" content="max" /><title>Relay Max</title></head><body><div id="root"></div></body></html>';
    // Switched off.
    const off = await relay({ on: false, webPage: () => WEB });
    try {
      const page = await raw(off.url, '/obs/', { headers: { cookie: as(OWNER), accept: 'text/html' } });
      expect([page.status, page.body]).toEqual([503, WEB]);
      expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(page.headers['cache-control']).toBe('no-store');
      expect(page.headers['content-security-policy']).toBe("default-src 'self';frame-ancestors 'self'"); // the web UI's own policy, not the bare page's; Relay itself may frame it here (the Studio)
      expect(page.headers['x-frame-options']).toBe('SAMEORIGIN');
      // The Studio's frame, in a browser that says so: an answer the page around it reads, not Relay's page inside Relay's page.
      const framed = await raw(off.url, '/obs/?embed=1', { headers: { cookie: as(OWNER), accept: 'text/html', 'sec-fetch-dest': 'iframe' } });
      expect([framed.status, JSON.parse(framed.body).code]).toEqual([503, 'obs_disabled']);
      expect((await raw(off.url, '/api/own', {})).headers['x-frame-options']).toBe('DENY'); // nowhere else
      // Any page under /obs/ (a bookmark of the Switcher's own page) is the same.
      expect((await raw(off.url, '/obs/scenes?x=1', { headers: { cookie: as(OWNER), accept: 'text/html' } })).body).toBe(WEB);
      const api = await raw(off.url, '/obs/api/x', { headers: { cookie: as(OWNER) } });
      expect(api.status).toBe(503);
      expect(JSON.parse(api.body)).toMatchObject({ code: 'obs_disabled' });
      // Who may not use the Switcher never gets the web UI at its address: the plain refusal, as before.
      const viewer = await raw(off.url, '/obs/', { headers: { cookie: as(VIEWER), accept: 'text/html' } });
      expect(viewer.status).toBe(403);
      expect(viewer.body).toContain('No access to the Switcher');
      expect(viewer.headers['content-security-policy']).toContain("default-src 'none'");
      // Signed out: to the sign-in page, as ever.
      expect((await raw(off.url, '/obs/', { headers: { accept: 'text/html' } })).status).toBe(302);
      // The Switcher's address is lower case only: /OBS/ is not it (the web UI's router says the same: router.tsx).
      const upper = await raw(off.url, '/OBS/', { headers: { cookie: as(OWNER), accept: 'text/html' } });
      expect(upper.status).toBe(404);
      expect(upper.body).not.toBe(WEB);
    } finally {
      await off.app.close();
    }
    // On, but nothing answers: 502 with Retry-After, and the same page.
    const down = await relay({ port: await freePort(), webPage: () => WEB });
    try {
      const page = await raw(down.url, '/obs/', { headers: { cookie: as(OWNER), accept: 'text/html' } });
      expect([page.status, page.body, page.headers['retry-after']]).toEqual([502, WEB, '5']);
      expect(page.headers['content-security-policy']).toBe("default-src 'self';frame-ancestors 'self'");
      const api = await raw(down.url, '/obs/api/x', { headers: { cookie: as(OWNER) } });
      expect(JSON.parse(api.body)).toMatchObject({ code: 'obs_unavailable' });
      expect(api.headers['content-type']).toContain('application/json');
    } finally {
      await down.app.close();
    }
    // A Relay that serves no web UI keeps the bare page.
    const none = await relay({ on: false, webPage: () => null });
    try {
      const page = await raw(none.url, '/obs/', { headers: { cookie: as(OWNER), accept: 'text/html' } });
      expect(page.status).toBe(503);
      expect(page.body).toContain('Video is turned off');
      expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    } finally {
      await none.app.close();
    }
  });

  it('while the supervisor says its child is not there, whatever holds the web port gets no connection and no signed header', async () => {
    // The stand-in CTD OBS Web keeps listening: it plays some other process on the child's port.
    const { app, url, child } = await relay();
    try {
      expect((await raw(url, '/obs/api/x', { headers: { cookie: as(OWNER) } })).status).toBe(200);
      const wsUrl = `${url.replace('http', 'ws')}/obs/ws`;
      // Between restarts, then stopped by an admin: in neither state is the port CTD OBS's.
      for (const [state, down] of [['restarting', () => child!.crash()], ['stopped', () => child!.obs.stopNow()]] as const) {
        await down();
        expect(child!.obs.status()).toMatchObject({ enabled: true, state, pid: null });
        seen.length = 0;
        const before = upstreamConnections;
        const api = await raw(url, '/obs/api/x', { headers: { cookie: as(OWNER), connection: 'close' } });
        expect(api.status, state).toBe(502);
        expect(JSON.parse(api.body), state).toMatchObject({ code: 'obs_unavailable', obs: { state } });
        expect(await wsOpen(wsUrl, { cookie: as(OWNER), origin: url }), state).toMatchObject({ status: 502 });
        expect(seen, state).toHaveLength(0);
        expect(upstreamConnections, state).toBe(before);
      }
      // Started again, it is CTD OBS's port again.
      await child!.obs.startNow();
      await waitFor(() => child!.obs.status().state === 'running', 5000, 'CTD OBS to run again');
      expect((await raw(url, '/obs/api/x', { headers: { cookie: as(OWNER) } })).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('nothing is forwarded without an identity header: a signer with nothing to give is a 500, never an unsigned request', async () => {
    const { app, url, child } = await relay();
    try {
      (child!.obs.identity as { headersFor: unknown }).headersFor = () => ({});
      const before = upstreamConnections;
      const api = await raw(url, '/obs/api/x', { headers: { cookie: as(OWNER), connection: 'close' } });
      expect(api.status).toBe(500);
      expect(JSON.parse(api.body)).toEqual({ error: 'Internal error', code: 'obs_proxy' });
      const socket = await wsOpen(`${url.replace('http', 'ws')}/obs/ws`, { cookie: as(OWNER), origin: url });
      expect(socket).toMatchObject({ status: 500 });
      expect(seen).toHaveLength(0);
      expect(upstreamConnections).toBe(before);
    } finally {
      await app.close();
    }
  });
});

describe('the audience binding', () => {
  const users = () => USERS;
  const owner = { user: OWNER, authSession: sessionOf(OWNER), method: 'GET' } as const;

  it('a header signed for Overlay is refused by CTD OBS, and the other way round, even with one secret', () => {
    const shared = path.join(tmpDir, 'shared.key');
    const overlay = createStudioIdentity({ file: shared, users });
    const obs = createObsIdentity({ file: shared, users });
    overlay.ensure();
    obs.ensure();
    const secret = Buffer.from(fs.readFileSync(shared, 'utf8').trim(), 'hex');
    const forOverlay = overlay.headersFor(owner, '/obs/api/x')[IDENTITY_HEADER];
    const forObs = obs.headersFor(owner, '/obs/api/x')[IDENTITY_HEADER];
    const at = (aud: typeof OBS_AUDIENCE, h: unknown) => verifyIdentity(h, { secret, audience: aud, method: 'GET', path: '/obs/api/x' });
    expect(at(OBS_AUDIENCE, forOverlay)).toEqual({ refused: 'audience' });
    expect(at(OVERLAY_AUDIENCE, forObs)).toEqual({ refused: 'audience' });
    expect(at(OBS_AUDIENCE, forObs)).toMatchObject({ claims: { aud: 'ctd-obs' } });
    expect(at(OVERLAY_AUDIENCE, forOverlay)).toMatchObject({ claims: { role: 'admin' } });
    // With their own keys (as deployed: obs-config/ and overlay-config/), the MAC fails first.
    const other = crypto.randomBytes(32);
    expect(verifyIdentity(forObs, { secret: other, audience: OBS_AUDIENCE, method: 'GET', path: '/obs/api/x' })).toEqual({ refused: 'signature' });
    // An aud can't be added or removed after signing: the payload is under the MAC.
    const [v, payload, mac] = String(forOverlay).split('.');
    const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString()) as IdentityClaims;
    const relabelled = `${v}.${Buffer.from(JSON.stringify({ ...claims, aud: 'ctd-obs' })).toString('base64url')}.${mac}`;
    expect(at(OBS_AUDIENCE, relabelled)).toEqual({ refused: 'signature' });
  });

  it('Overlay\'s own verifier refuses a CTD OBS header made with its very secret', async () => {
    const shared = path.join(tmpDir, 'shared2.key');
    const obs = createObsIdentity({ file: shared, users });
    obs.ensure();
    const header = obs.headersFor(owner, '/api/v1/overlays')[IDENTITY_HEADER];
    const verifier = path.resolve(__dirname, '../../../../overlay/src/auth/relay-identity.js');
    const mod = (await import(verifier)) as { createRelayIdentity: (o: { file: string }) => { of: (req: unknown) => { identity?: unknown; reason?: string } } };
    const ri = mod.createRelayIdentity({ file: shared });
    const req = { headers: { [IDENTITY_HEADER]: header }, method: 'GET', url: '/api/v1/overlays', client: { proxied: true }, socket: { remoteAddress: '127.0.0.1' } };
    expect(ri.of(req)).toMatchObject({ reason: 'audience' });
    // While Overlay's own header (the same claims, Overlay's audience) is taken.
    const ov = createStudioIdentity({ file: shared, users });
    ov.ensure();
    const ok = { ...req, headers: { [IDENTITY_HEADER]: ov.headersFor(owner, '/api/v1/overlays')[IDENTITY_HEADER] } };
    expect(ri.of(ok)).toMatchObject({ identity: { uid: OWNER.id, role: 'admin' } });
  });

  it('CTD OBS never shares Overlay\'s secret file, and signs nothing for a viewer', () => {
    expect(() => createObsIdentity({ file: OVERLAY_SECRET_FILE, users, overlayFile: OVERLAY_SECRET_FILE })).toThrow(/must not share/);
    const obs = createObsIdentity({ file: path.join(tmpDir, 'v.key'), users });
    obs.ensure();
    expect(obs.headersFor({ user: VIEWER, authSession: sessionOf(VIEWER), method: 'GET' }, '/obs/')).toEqual({});
    const claims = JSON.parse(Buffer.from(obs.headersFor({ user: OPERATOR, authSession: sessionOf(OPERATOR), method: 'GET' }, '/obs/')[IDENTITY_HEADER]!.split('.')[1]!, 'base64url').toString()) as IdentityClaims;
    expect(claims).toMatchObject({ aud: 'ctd-obs', role: 'operator' });
  });
});

describe('helpers', () => {
  it('R1\'s supervisor (createObs) signs for audience ctd-obs with its own key in obs-config', () => {
    const obs = createObs({ config: { dataDir: tmpDir, logLevel: 'info' }, log: silentLog, env: {}, users: () => USERS });
    expect(obs.identity.audience).toBe(OBS_AUDIENCE);
    expect(obs.config.identityFile).toBe(path.join(tmpDir, 'obs-config', 'relay-identity.key'));
    obs.identity.ensure();
    const header = obs.identity.headersFor({ user: OWNER, authSession: sessionOf(OWNER), method: 'GET' }, '/obs/');
    const secret = Buffer.from(fs.readFileSync(obs.config.identityFile, 'utf8').trim(), 'hex');
    expect(verifyIdentity(header[IDENTITY_HEADER], { secret, audience: OBS_AUDIENCE, method: 'GET', path: '/obs/' })).toMatchObject({ claims: { aud: 'ctd-obs', role: 'admin' } });
    expect(verifyIdentity(header[IDENTITY_HEADER], { secret, audience: OVERLAY_AUDIENCE, method: 'GET', path: '/obs/' })).toEqual({ refused: 'audience' });
  });

  it('obsTarget and smugglesPath', () => {
    expect(obsTarget('/obs/a/./b/../c?q=1')).toEqual({ path: '/a/c?q=1', public: '/obs/a/c?q=1' });
    expect(obsTarget('/obs/')).toEqual({ path: '/', public: '/obs/' });
    expect(obsTarget('/obs/x?next=%2F..%2F')).toEqual({ path: '/x?next=%2F..%2F', public: '/obs/x?next=%2F..%2F' }); // only the path is checked
    expect(obsTarget('//evil.example/obs/')).toMatchObject({ status: 404 });
    expect(obsTarget('/obsx/')).toMatchObject({ status: 404 });
    expect(smugglesPath('/obs/a%2fb')).toBe(true);
    expect(smugglesPath('/obs/a%20b')).toBe(false);
    expect(smugglesPath('/obs//a')).toBe(true);
    expect(smugglesPath('/obs/a?b=//c')).toBe(false);
    expect(obsTarget('/obs//evil.example/x')).toMatchObject({ status: 400, code: 'bad_path' });
  });

  it('the stand-in rejects a request with no identity at all (the header is what CTD OBS trusts)', async () => {
    const direct = await new Promise<number>((resolve, reject) => {
      const s = net.connect(upstreamPort, '127.0.0.1', () => s.write('GET /obs/api/x HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n'));
      let buf = '';
      s.on('data', (d) => {
        buf += d;
      });
      s.on('end', () => resolve(Number(buf.split(' ')[1])));
      s.on('error', reject);
    });
    expect(direct).toBe(401);
  });
});

describe('/obs/ against the real CTD OBS stub (R5, relay/tools/ctd-obs-stub)', () => {
  it('the stub, which takes stripped paths only, verifies the identity Relay forwards (audience ctd-obs), and its own refusal of a forged one', async () => {
    const stubPath = path.resolve(__dirname, '../../../tools/ctd-obs-stub/lib/stub.mjs');
    type Stub = { webPort: number; ready: Promise<void>; stop: () => Promise<void> | void };
    const { startStub, parseConfig } = (await import(stubPath)) as { startStub: (cfg: unknown, o: unknown) => Promise<Stub>; parseConfig: (env: unknown, argv: string[]) => unknown };
    const stubData = path.join(tmpDir, 'stub-data');
    fs.mkdirSync(stubData, { recursive: true, mode: 0o700 });
    const pwFile = path.join(tmpDir, 'stub-ws-password');
    fs.writeFileSync(pwFile, `${crypto.randomBytes(32).toString('base64url')}\n`, { mode: 0o600 });
    const stubEnv = { CTD_OBS_SUPERVISED: '1', CTD_OBS_DATA_DIR: stubData, CTD_OBS_WS_PASSWORD_FILE: pwFile, CTD_OBS_IDENTITY_FILE: OBS_SECRET_FILE, CTD_OBS_WEB_BASE_PATH: '/obs' };
    const stub = await startStub(parseConfig(stubEnv, ['--web-port', '0', '--ws-port', '0']), { log: () => {} });
    await stub.ready;
    const { app, url } = await relay({ port: stub.webPort });
    try {
      const who = await raw(url, '/obs/whoami?x=1', { headers: { cookie: as(OPERATOR), [IDENTITY_HEADER]: 'v1.forged.x' } });
      expect(who.status).toBe(200);
      const body = JSON.parse(who.body) as { path: string; identity: { verified: boolean; reason: string | null; claims: IdentityClaims } };
      expect(body.path).toBe('/whoami?x=1');
      expect(body.identity).toMatchObject({ verified: true, reason: null, claims: { aud: 'ctd-obs', name: 'alex', role: 'operator', m: 'GET', p: '/whoami?x=1' } });
      const page = await raw(url, '/obs/', { headers: { cookie: as(OWNER), accept: 'text/html' } });
      expect(page.status).toBe(200);
      expect(page.body).toMatch(/data-verified="true"/);
    } finally {
      await app.close();
      await stub.stop();
    }
  });
});
