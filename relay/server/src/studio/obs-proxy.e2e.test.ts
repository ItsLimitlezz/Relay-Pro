// End to end: the /obs/ proxy on Relay's real app (buildApp: its auth plugin, helmet,
// @fastify/websocket and every other route) with the REAL stand-in CTD OBS
// (relay/tools/ctd-obs-stub) started by R1's supervisor as its child, the way the image starts CTD
// OBS (obs.e2e.test.ts), and on every listener Relay has: its own port, the LAN plain-HTTP port,
// the Cloudflare tunnel's listener and the loopback internal link. A stand-in Studio runs beside it.
//
// Proved here, in order: off means 503 obs_disabled and nothing connected; switched on, a signed-in
// page load shows the right person and role, and the page's WebSocket works through the proxy; a
// header the client sends cannot impersonate, not even one signed with the child's real key; a
// header the child has seen is refused when replayed, to it or through Relay; a header for CTD OBS
// is no good at Overlay and the other way round (their own keys, and the audience when the keys are
// the same); signed out is refused with no connection made to the child; /obs/ is served exactly
// where /studio/ is; Relay's other WebSocket routes still upgrade; the child down is 502. About 5 s.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../shared/api.js';
import { createLanHandler } from '../api/lan.js';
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
import { createHttpListener, type HttpListener } from '../tls/http-listener.js';
import { createTunnelListener, type TunnelListener } from '../tunnel/listener.js';
import { createStudioIdentity, IDENTITY_HEADER, signIdentity, type IdentityClaims } from './identity.js';
import { bindStudio, createStudio, type Studio } from './index.js';
import { createInternalListener, type InternalListener } from './internal-link.js';
import { bindObs, createObs, type Obs } from './obs.js';
import { freePort, waitFor } from './test-helpers.js';

const STUB = fileURLToPath(new URL('../../../tools/ctd-obs-stub/ctd-obs-stub.mjs', import.meta.url));
const FAKE_OVERLAY = fileURLToPath(new URL('./fixtures/fake-overlay.mjs', import.meta.url));
const OVERLAY_VERIFIER = fileURLToPath(new URL('../../../../overlay/src/auth/relay-identity.js', import.meta.url));

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}
interface Who {
  cookie: string;
  csrf: string;
  id: string;
}
interface WhoAmI {
  path: string;
  forwardedPrefix: string | null;
  identity: { verified: boolean; reason: string | null; claims: IdentityClaims };
}
interface Echo {
  method: string;
  path: string;
  headers: Record<string, string>;
  identity: { present: boolean; verified: boolean; reason: string | null; claims: IdentityClaims | null };
}

/** One HTTP request as written (any Host, no path clean-up), to any of Relay's listeners or straight to the child. */
function ask(port: number, target: string, opts: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method: opts.method ?? 'GET', headers: opts.headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => {
        body += d;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

type Opened = { ws: WebSocket; first: string } | { status: number; body: string };
/** Open a WebSocket: its first message, or the refusal. */
function open(port: number, target: string, headers: Record<string, string>): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${target}`, { headers });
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

/** Open a WebSocket: resolves with how it went (opened, then perhaps closed with a code; or refused with a status). */
function upgrade(port: number, target: string, headers: Record<string, string>, protocols?: string[]): Promise<{ opened: boolean; status?: number; closeCode?: number; body?: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${target}`, protocols ?? [], { headers });
    ws.once('open', () => {
      const timer = setTimeout(() => {
        ws.terminate();
        resolve({ opened: true });
      }, 300);
      ws.once('close', (code) => {
        clearTimeout(timer);
        resolve({ opened: true, closeCode: code });
      });
    });
    ws.once('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d) => {
        body += d;
      });
      res.on('end', () => resolve({ opened: false, status: res.statusCode ?? 0, body }));
    });
    ws.once('error', (err) => {
      if (ws.readyState === WebSocket.CONNECTING) reject(err);
    });
  });
}

const listening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });

describe.skipIf(process.platform === 'win32')('/obs/ end to end: Relay\'s app, R1\'s supervisor and the real stand-in CTD OBS behind the proxy', () => {
  let tmp: string;
  let dataDir: string;
  let app: FastifyInstance;
  let repos: Repos;
  let studio: Studio;
  let obs: Obs;
  let lan: HttpListener;
  let tunnel: TunnelListener;
  let internal: InternalListener;
  let port: number; // Relay's own
  let lanPort: number;
  let tunnelPort: number;
  let internalPort: number;
  let webPort: number; // the child's
  let origin: string;
  let admin: Who;
  let operator: Who;

  const signIn = (username: string, role: 'admin' | 'operator'): Who => {
    const user = repos.users.create({ username, passwordHash: 'x', role });
    const { record, token } = repos.authSessions.create(user.id, { ip: null, userAgent: null });
    return { cookie: `${SESSION_COOKIE}=${token}`, csrf: record.csrfToken, id: user.id };
  };
  const system = (action: string, who: Who = admin, body?: unknown) =>
    ask(port, `/api/system/obs${action}`, { method: body === undefined && action ? 'POST' : body === undefined ? 'GET' : 'PUT', headers: { cookie: who.cookie, [CSRF_HEADER]: who.csrf, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const obsKeyFile = () => path.join(dataDir, 'obs-config', 'relay-identity.key');
  const overlayKeyFile = () => path.join(dataDir, 'overlay-config', 'relay-identity.key');
  const key = (file: string) => Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
  /** The child's own view, straight to its port (never through Relay). */
  const stubState = async () => JSON.parse((await ask(webPort, '/__stub/state')).body) as { pageSockets: number; listening: { host: string; webPort: number } };
  /** Straight to the child as a process on this machine would reach it: over loopback, with a forwarding header. */
  const straight = (target: string, header: string) => ask(webPort, target, { headers: { 'x-forwarded-for': '192.0.2.10', [IDENTITY_HEADER]: header } });
  /**
   * TCP connections this process (Relay runs in it) starts to the child's web port while `during`
   * runs. Its /healthz is read only every minute here, so in a test these are the proxy's.
   */
  const connectionsToChild = async (during: () => Promise<void>): Promise<number> => {
    let count = 0;
    const connect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket;
    const spy = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket, ...args: unknown[]) {
      // connect(options), connect(port, host) or, from net.createConnection, connect([options, callback]).
      const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
      const to = typeof first === 'object' && first !== null ? (first as { port?: unknown }).port : first;
      if (Number(to) === webPort) count++;
      return connect.apply(this, args);
    } as never);
    try {
      await during();
    } finally {
      spy.mockRestore();
    }
    return count;
  };

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-proxy-e2e-'));
    dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir);
    // A launcher as the image has one at /opt/ctd-obs/bin/ctd-obs-server: a program with no arguments.
    const launcher = path.join(tmp, 'ctd-obs-server');
    fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
    webPort = await freePort();
    const wsPort = await freePort();

    const secretBox = createSecretBox(crypto.randomBytes(32));
    repos = createRepos(openDatabase(':memory:'), secretBox);

    const overlayDir = path.join(tmp, 'overlay');
    fs.mkdirSync(path.join(overlayDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(overlayDir, 'src', 'main.js'), '');
    studio = createStudio({
      config: { dataDir, ffmpegBin: 'ffmpeg', logLevel: 'info' },
      log: pino({ level: 'silent' }),
      env: { PATH: process.env.PATH, OVERLAY_DIR: overlayDir, OVERLAY_PORT: String(await freePort()) },
      users: () => repos.users.list(),
      supervisor: { args: [FAKE_OVERLAY], readyIntervalMs: 50 },
    });
    // R1's service as main() makes it: off until an admin switches it on.
    obs = createObs({
      config: { dataDir, logLevel: 'info' },
      log: pino({ level: 'silent' }),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, RELAY_PRO_OBS_CMD: launcher, RELAY_PRO_OBS_WEB_PORT: String(webPort), RELAY_PRO_OBS_WS_PORT: String(wsPort) },
      settings: repos.settings,
      users: () => repos.users.list(),
      healthIntervalMs: 60_000,
      supervisor: { readyIntervalMs: 50, backoff: { initialMs: 200, maxMs: 1000, resetAfterMs: 60_000 } },
    });

    const config = { tlsMode: 'off', version: '1.2.3', webPort: 8443, httpPort: 8080, trustProxy: false, rtmpPort: 1935, dataDir, edition: 'max' } as AppConfig;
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
    bindObs(services, obs);
    app = await buildApp(services, null);
    await app.listen({ host: '127.0.0.1', port: 0 });
    port = (app.server.address() as AddressInfo).port;
    origin = `http://127.0.0.1:${port}`;
    // Relay's three other listeners, as main() and the TLS manager make them.
    const handoff = createLanHandler(app);
    lan = createHttpListener({ port: 0, host: '127.0.0.1', publicPort: 8443, challenges: new Map(), log: pino({ level: 'silent' }), lanHandler: () => handoff });
    lanPort = await lan.listen();
    tunnel = createTunnelListener({ port: 0, handler: () => handoff, log: pino({ level: 'silent' }) });
    tunnelPort = await tunnel.listen();
    internal = createInternalListener({ app, port: 0 });
    internalPort = await internal.listen();

    admin = signIn('ann', 'admin');
    operator = signIn('ole', 'operator');
    studio.start();
    obs.start();
    await waitFor(() => studio.status().state === 'running', 20_000, 'the Studio stand-in to run');
  }, 60_000);

  afterAll(async () => {
    await obs?.stop();
    await studio?.stop();
    await Promise.all([lan?.close(), tunnel?.close(), internal?.close()]);
    await app?.close();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }, 90_000);

  it('off: 503 obs_disabled for a signed-in person, the sign-in rule for anyone else, and nothing is connected or written', async () => {
    expect(obs.status()).toMatchObject({ enabled: false, state: 'disabled', pid: null });
    const connections = await connectionsToChild(async () => {
      const off = await ask(port, '/obs/whoami', { headers: { cookie: operator.cookie } });
      expect(off.status).toBe(503);
      expect(JSON.parse(off.body)).toMatchObject({ code: 'obs_disabled' });
      const page = await ask(port, '/obs/', { headers: { cookie: admin.cookie, accept: 'text/html' } });
      expect(page.status).toBe(503);
      expect(page.headers['content-type']).toContain('text/html');
      expect(await open(port, '/obs/ws', { cookie: admin.cookie, origin })).toMatchObject({ status: 503 });
      // Signed out it is the sign-in rule, as with it on: not a look at whether it is on.
      expect((await ask(port, '/obs/whoami')).status).toBe(401);
      expect((await ask(port, '/obs/', { headers: { accept: 'text/html' } })).headers.location).toBe('/login?next=%2Fobs%2F');
    });
    expect(connections).toBe(0);
    expect(await listening(webPort)).toBe(false);
    expect(fs.readdirSync(dataDir).sort()).toEqual(['overlay', 'overlay-config']);
    // What was there before is what it was: Relay's health, and the Studio behind its own proxy.
    expect(JSON.parse((await ask(port, '/healthz')).body)).toEqual({ ok: true, version: '1.2.3', studio: 'running' });
    expect(await ask(port, '/studio/x', { headers: { cookie: admin.cookie } })).toMatchObject({ status: 404, body: 'no' });
  });

  it('switched on by an admin, the child runs with its own key, which is not Overlay\'s', async () => {
    expect((await system('', admin, { enabled: true })).status).toBe(200);
    await waitFor(() => obs.status().state === 'running', 20_000, 'CTD OBS to run');
    expect((await stubState()).listening).toEqual(expect.objectContaining({ host: '127.0.0.1', webPort }));
    expect(obs.config.identityFile).toBe(obsKeyFile());
    expect(studio.identity.file).toBe(overlayKeyFile());
    expect(key(obsKeyFile()).length).toBe(32);
    expect(key(obsKeyFile()).equals(key(overlayKeyFile()))).toBe(false);
  });

  it('a signed-in page load shows the right person and role; paths arrive with the prefix stripped', async () => {
    const page = await ask(port, '/obs/', { headers: { cookie: operator.cookie, accept: 'text/html' } });
    expect(page.status).toBe(200);
    expect(page.body).toContain('data-verified="true"');
    expect(page.body).toContain('<b id="identity-name">ole</b> (<span id="identity-role">operator</span>)');
    expect(page.body).toContain('data-forwarded-prefix="/obs"');
    // The child's page comes with the child's headers: Relay's Content-Security-Policy is not put on it.
    expect(page.headers['content-security-policy']).toBeUndefined();
    const adminPage = await ask(port, '/obs/', { headers: { cookie: admin.cookie, accept: 'text/html' } });
    expect(adminPage.body).toContain('<b id="identity-name">ann</b> (<span id="identity-role">admin</span>, owner)');

    const who = JSON.parse((await ask(port, '/obs/whoami?x=1', { headers: { cookie: operator.cookie } })).body) as WhoAmI;
    expect(who).toMatchObject({ path: '/whoami?x=1', forwardedPrefix: '/obs' });
    expect(who.identity).toMatchObject({ verified: true, claims: { aud: 'ctd-obs', uid: operator.id, name: 'ole', role: 'operator', owner: false, m: 'GET', p: '/whoami?x=1' } });
    expect(who.identity.claims.exp - who.identity.claims.iat).toBe(30_000);

    const bare = await ask(port, '/obs?a=b');
    expect(bare.status).toBe(308);
    expect(bare.headers.location).toBe('/obs/?a=b');
    // A path the child would read as another one never reaches it.
    for (const p of ['/obs//whoami', '/obs//evil.example/whoami', '/obs/a/..%2fwhoami', '/obs/a\\..\\whoami']) expect((await ask(port, p, { headers: { cookie: admin.cookie } })).status, p).toBe(400);
    for (const p of ['/obs/../healthz', '/obs/%2e%2e/api/system/obs', '/obs/__stub/state']) expect((await ask(port, p, { headers: { cookie: admin.cookie } })).status, p).toBe(404);
  });

  it('the page\'s WebSocket works through the proxy, as the person who opened it', async () => {
    const socket = await open(port, '/obs/ws', { cookie: operator.cookie, origin });
    if (!('ws' in socket)) throw new Error(`no websocket: ${socket.status} ${socket.body}`);
    expect(JSON.parse(socket.first)).toMatchObject({ type: 'hello', path: '/ws', user: { uid: operator.id, name: 'ole', role: 'operator', owner: false } });
    const echoed = new Promise<string>((resolve) => socket.ws.once('message', (m) => resolve(String(m))));
    socket.ws.send('scene?');
    expect(JSON.parse(await echoed)).toEqual({ type: 'echo', data: 'scene?' });
    expect((await stubState()).pageSockets).toBe(1);
    socket.ws.terminate();
    for (let i = 0; i < 100 && (await stubState()).pageSockets !== 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect((await stubState()).pageSockets).toBe(0);
    // Not from another site's page, and not without saying where from.
    expect(await open(port, '/obs/ws', { cookie: operator.cookie, origin: 'https://evil.example' })).toMatchObject({ status: 403 });
    expect(await open(port, '/obs/ws', { cookie: operator.cookie })).toMatchObject({ status: 403 });
  });

  it('a header the client sends cannot impersonate: not a made-up one, not one signed with the child\'s real key', async () => {
    const claims: IdentityClaims = { v: 1, uid: admin.id, name: 'ann', role: 'admin', owner: true, sid: 's'.repeat(32), iat: Date.now(), exp: Date.now() + 30_000, jti: crypto.randomBytes(16).toString('base64url'), m: 'GET', p: '/whoami' };
    const wrongKey = signIdentity(crypto.randomBytes(32), claims, 'ctd-obs');
    // The worst case: someone who can read the key file signs the admin in. The proxy still drops it.
    const realKey = signIdentity(key(obsKeyFile()), { ...claims, jti: crypto.randomBytes(16).toString('base64url') }, 'ctd-obs');
    for (const forged of ['v1.forged.x', wrongKey, realKey]) {
      const who = JSON.parse((await ask(port, '/obs/whoami', { headers: { cookie: operator.cookie, [IDENTITY_HEADER]: forged, 'x-ctd-role': 'admin', 'x-forwarded-for': '192.0.2.99' } })).body) as WhoAmI;
      expect(who.identity).toMatchObject({ verified: true, claims: { uid: operator.id, name: 'ole', role: 'operator', owner: false } });
      const socket = await open(port, '/obs/ws', { cookie: operator.cookie, origin, [IDENTITY_HEADER]: forged.replace('/whoami', '/ws') });
      if (!('ws' in socket)) throw new Error(`no websocket: ${socket.status} ${socket.body}`);
      expect(JSON.parse(socket.first)).toMatchObject({ user: { name: 'ole', role: 'operator' } });
      socket.ws.terminate();
    }
    // Signed out, a header gets nobody in at all.
    expect((await ask(port, '/obs/whoami', { headers: { [IDENTITY_HEADER]: realKey } })).status).toBe(401);
  });

  it('a header the child has seen is refused when replayed: straight to the child, and through Relay it is replaced', async () => {
    // /echo shows what Relay forwarded, the signed header too: an eavesdropper on loopback has as much.
    const first = JSON.parse((await ask(port, '/obs/echo', { headers: { cookie: admin.cookie } })).body) as Echo;
    expect(first.identity).toMatchObject({ verified: true, claims: { name: 'ann', role: 'admin', m: 'GET', p: '/echo' } });
    const header = first.headers[IDENTITY_HEADER]!;
    expect(first.headers.cookie).toBeUndefined();
    expect(first.headers['x-forwarded-prefix']).toBe('/obs');
    // Once more for the same request: the child has seen its jti.
    const again = JSON.parse((await straight('/echo', header)).body) as Echo;
    expect(again.identity).toMatchObject({ present: true, verified: false, reason: 'replayed' });
    // For any other request it names the wrong one, so it is no way in to the page or its socket.
    const other = await straight('/whoami', header);
    expect(other.status).toBe(401);
    expect(JSON.parse(other.body)).toMatchObject({ code: 'identity_invalid', reason: 'another-request' });
    // Sent through Relay by the operator, the admin's header is dropped: the operator stays the operator.
    const through = JSON.parse((await ask(port, '/obs/echo', { headers: { cookie: operator.cookie, [IDENTITY_HEADER]: header } })).body) as Echo;
    expect(through.identity).toMatchObject({ verified: true, claims: { name: 'ole', role: 'operator' } });
    expect(through.headers[IDENTITY_HEADER]).not.toBe(header);
    expect(through.identity.claims!.jti).not.toBe(first.identity.claims!.jti);
  });

  it('a header for CTD OBS is no good at Overlay, nor Overlay\'s at CTD OBS: their own keys, and the audience when the keys are the same', async () => {
    const { createRelayIdentity } = (await import(OVERLAY_VERIFIER)) as { createRelayIdentity: (o: { file: string }) => { of: (req: unknown) => { identity?: unknown; reason?: string } } };
    const atOverlay = (file: string, header: string, target: string) =>
      createRelayIdentity({ file }).of({ headers: { [IDENTITY_HEADER]: header }, method: 'GET', url: target, client: { proxied: true }, socket: { remoteAddress: '127.0.0.1' } });
    // What Relay really sends CTD OBS for this admin (the child shows it; its jti is new to Overlay).
    const forObs = (JSON.parse((await ask(port, '/obs/echo', { headers: { cookie: admin.cookie } })).body) as Echo).headers[IDENTITY_HEADER]!;
    expect(atOverlay(overlayKeyFile(), forObs, '/echo')).toMatchObject({ reason: 'signature' });
    // Even if Overlay had been given CTD OBS's key, the audience keeps it out.
    expect(atOverlay(obsKeyFile(), forObs, '/echo')).toMatchObject({ reason: 'audience' });

    // The other way: what Relay signs for the Studio, for the same person and a path the child serves.
    const user = repos.users.get(admin.id)!;
    const session = repos.authSessions.peek!(admin.cookie.slice(SESSION_COOKIE.length + 1))!;
    const req = { user, authSession: session, method: 'GET' } as Parameters<Studio['identity']['headersFor']>[0];
    const forOverlay = studio.identity.headersFor(req, '/whoami')[IDENTITY_HEADER]!;
    const refusedByKey = await straight('/whoami', forOverlay);
    expect(refusedByKey.status).toBe(401);
    expect(JSON.parse(refusedByKey.body)).toMatchObject({ code: 'identity_invalid', reason: 'signature' });
    // And with the very same key in both places, the audience keeps Overlay's header out of CTD OBS.
    const sameKey = createStudioIdentity({ file: obsKeyFile(), users: () => repos.users.list() });
    sameKey.ensure();
    const refusedByAudience = await straight('/whoami', sameKey.headersFor(req, '/whoami')[IDENTITY_HEADER]!);
    expect(refusedByAudience.status).toBe(401);
    expect(JSON.parse(refusedByAudience.body)).toMatchObject({ code: 'identity_invalid', reason: 'audience' });
    // While Overlay takes its own, and CTD OBS its own (above).
    expect(atOverlay(overlayKeyFile(), studio.identity.headersFor(req, '/api/v1/overlays')[IDENTITY_HEADER]!, '/api/v1/overlays')).toMatchObject({ identity: { uid: admin.id, role: 'admin' } });
  });

  it('signed out is refused with no connection made to the child: a request, a page load, a WebSocket, a token, a forged header', async () => {
    const forged = signIdentity(key(obsKeyFile()), { v: 1, uid: admin.id, name: 'ann', role: 'admin', owner: true, sid: 's'.repeat(32), iat: Date.now(), exp: Date.now() + 30_000, jti: crypto.randomBytes(16).toString('base64url'), m: 'GET', p: '/ws' }, 'ctd-obs');
    const connections = await connectionsToChild(async () => {
      const api = await ask(port, '/obs/whoami');
      expect(api.status).toBe(401);
      expect(JSON.parse(api.body)).toEqual({ error: 'Not logged in', code: 'unauthenticated' });
      const page = await ask(port, '/obs/scenes?tab=1', { headers: { accept: 'text/html' } });
      expect(page.status).toBe(302);
      expect(page.headers.location).toBe(`/login?next=${encodeURIComponent('/obs/scenes?tab=1')}`);
      expect((await ask(port, '/obs/whoami', { method: 'POST', headers: { origin, 'content-length': 0 } })).status).toBe(401);
      // No token is a way in: not Relay's, not Overlay's, not a made-up one.
      for (const authorization of ['Bearer skp_pat_abcdefghijklmnop', 'Bearer ctd_abcdefghijklmnop', 'Basic YTpi']) expect((await ask(port, '/obs/whoami', { headers: { authorization } })).status, authorization).toBe(401);
      expect((await ask(port, '/obs/whoami', { headers: { cookie: `${SESSION_COOKIE}=not-a-session` } })).status).toBe(401);
      expect(await open(port, '/obs/ws', { origin })).toMatchObject({ status: 401 });
      expect(await open(port, '/obs/ws', { origin, [IDENTITY_HEADER]: forged, authorization: 'Bearer skp_pat_abcdefghijklmnop' })).toMatchObject({ status: 401 });
      // The sign-in page's `next` is the path asked for, on this origin: nothing in it names another site.
      for (const p of ['/obs/x?next=//evil.example', '/obs/x?a=https://evil.example/']) {
        const to = (await ask(port, p, { headers: { accept: 'text/html' } })).headers.location!;
        expect(to.startsWith('/login?next=%2Fobs%2F'), to).toBe(true);
      }
      expect((await ask(port, '/obs//evil.example/', { headers: { accept: 'text/html' } })).status).toBe(400);
    });
    expect(connections).toBe(0);
    expect((await stubState()).pageSockets).toBe(0);
    // (The count does see the proxy's connections: a signed-in WebSocket makes one of its own.)
    const counted = await connectionsToChild(async () => {
      const socket = await open(port, '/obs/ws', { cookie: admin.cookie, origin });
      if (!('ws' in socket)) throw new Error('no websocket');
      socket.ws.terminate();
    });
    expect(counted).toBe(1);
  });

  it('/obs/ is served exactly where /studio/ is: Relay\'s own port and the tunnel\'s listener; not the LAN plain-HTTP port, not the internal link', async () => {
    const signedIn = { cookie: admin.cookie };
    // Relay's own port: both are served (the stand-in Overlay answers 404 "no" to everything).
    expect((await ask(port, '/obs/whoami', { headers: signedIn })).status).toBe(200);
    expect(await ask(port, '/studio/x', { headers: signedIn })).toMatchObject({ status: 404, body: 'no' });

    // The LAN plain-HTTP port hands over /api/v1, /dock and /overlay only: both are sent to HTTPS,
    // with or without a session cookie (a cookie set over HTTPS is Secure and never comes this way).
    for (const headers of [signedIn, {}]) {
      for (const p of ['/obs/whoami', '/obs/', '/studio/x']) {
        const res = await ask(lanPort, p, { headers: { ...headers, host: 'overlay.example.com' } });
        expect(res.status, p).toBe(301);
        expect(res.headers.location, p).toBe(`https://overlay.example.com:8443${p}`);
      }
    }
    expect(await open(lanPort, '/obs/ws', { cookie: admin.cookie, origin: `http://127.0.0.1:${lanPort}` })).toMatchObject({ status: 301 });
    for (const p of ['/api/v1/../../obs/whoami', '/api/v1/..%2f..%2fobs/whoami', '/dock/..\\..\\obs/whoami', '/overlay/../obs/whoami']) expect((await ask(lanPort, p, { headers: signedIn })).status, p).not.toBe(200);
    // (What it does hand over still gets there.)
    expect((await ask(lanPort, '/api/v1/status')).status).toBe(401);

    // The tunnel's listener: both are served, for the visitor Cloudflare names, over https.
    const visitor = { host: 'overlay.example.com', 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '203.0.113.1', 'x-forwarded-proto': 'http' };
    const echo = JSON.parse((await ask(tunnelPort, '/obs/echo', { headers: { ...signedIn, ...visitor } })).body) as Echo;
    expect(echo.identity).toMatchObject({ verified: true, claims: { name: 'ann' } });
    expect(echo.headers).toMatchObject({ 'x-forwarded-for': '198.51.100.7', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'overlay.example.com', 'x-forwarded-prefix': '/obs' });
    expect(echo.headers['cf-connecting-ip']).toBeUndefined();
    expect(await ask(tunnelPort, '/studio/x', { headers: { ...signedIn, ...visitor } })).toMatchObject({ status: 404, body: 'no' });
    expect((await ask(tunnelPort, '/obs/whoami', { headers: visitor })).status).toBe(401);
    expect((await ask(tunnelPort, '/obs/', { headers: { ...visitor, accept: 'text/html' } })).headers.location).toBe('/login?next=%2Fobs%2F');
    const viaTunnel = await open(tunnelPort, '/obs/ws', { ...signedIn, host: 'overlay.example.com', origin: 'https://overlay.example.com' });
    if (!('ws' in viaTunnel)) throw new Error(`no websocket through the tunnel: ${viaTunnel.status} ${viaTunnel.body}`);
    expect(JSON.parse(viaTunnel.first)).toMatchObject({ type: 'hello', user: { name: 'ann', role: 'admin' } });
    viaTunnel.ws.terminate();
    // The browser is on https there: a page on plain http is another origin.
    expect(await open(tunnelPort, '/obs/ws', { ...signedIn, host: 'overlay.example.com', origin: 'http://overlay.example.com' })).toMatchObject({ status: 403 });
    expect(await open(tunnelPort, '/obs/ws', { host: 'overlay.example.com', origin: 'https://overlay.example.com' })).toMatchObject({ status: 401 });

    // The internal link serves /api/v1 and nothing else, and refuses every upgrade.
    for (const p of ['/obs/whoami', '/obs/', '/obs', '/studio/x', '/api/v1/../../obs/whoami', '/api/v1/..\\..\\obs/whoami', '/api/v1//obs/whoami']) {
      const res = await ask(internalPort, p, { headers: signedIn });
      expect(res.status, p).toBe(404);
      expect(res.body, p).not.toContain('identity');
    }
    expect(await open(internalPort, '/obs/ws', { cookie: admin.cookie, origin: `http://127.0.0.1:${internalPort}` })).toMatchObject({ status: 404 });
    expect((await ask(internalPort, '/api/v1/status')).status).toBe(401);
  });

  it('Relay\'s other WebSocket routes still upgrade with /obs/ there: the web UI\'s, the chat overlay\'s, the OBS socket and the uplink under /api/v1', async () => {
    // The web UI's own socket (session cookie, Relay's Origin check).
    const ui = await open(port, '/api/ws', { cookie: admin.cookie, origin });
    if (!('ws' in ui)) throw new Error(`/api/ws did not upgrade: ${ui.status} ${ui.body}`);
    expect(JSON.parse(ui.first)).toMatchObject({ type: 'hello' });
    ui.ws.terminate();
    expect(await open(port, '/api/ws', { cookie: admin.cookie, origin: 'https://evil.example' })).toMatchObject({ status: 403 });
    // The chat overlay's: it upgrades, then closes an unknown token itself (4401), as before.
    expect(await upgrade(port, `/overlay/ws?token=${'x'.repeat(43)}`, {})).toMatchObject({ opened: true, closeCode: 4401 });
    // The OBS socket: an app's bearer token, on Relay's own port, the LAN port and the tunnel's.
    const { secret } = repos.apiTokens.create({ name: 'Live mobile', scopes: ['obs:control', 'obs:write'], createdBy: null, profileId: null });
    for (const at of [port, lanPort, tunnelPort]) expect(await upgrade(at, '/api/v1/obs/socket', { authorization: `Bearer ${secret}` }), String(at)).toMatchObject({ opened: true });
    expect(await upgrade(port, '/api/v1/obs/socket', {})).toMatchObject({ opened: false, status: 401 });
    // The uplink answers for itself (no such app is registered here), not /obs/ for it.
    const uplink = await upgrade(port, '/api/v1/apps/ctd-obs/obs/uplink', { authorization: `Bearer ${secret}` });
    expect(uplink).toMatchObject({ opened: false, status: 404 });
    expect(uplink.body).toContain('No app is registered');
    // And /obs/ takes none of theirs: an /obs/ socket is still CTD OBS's.
    const mine = await open(port, '/obs/ws', { cookie: admin.cookie, origin });
    if (!('ws' in mine)) throw new Error('no websocket');
    expect(JSON.parse(mine.first)).toMatchObject({ type: 'hello', path: '/ws' });
    mine.ws.terminate();
  });

  it('the child down: 502 obs_unavailable while it restarts, served again once it runs; stopped by an admin, nothing is connected', async () => {
    const pid = obs.status().pid;
    await ask(webPort, '/__stub/crash', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"code":1}' });
    await waitFor(() => obs.status().state === 'restarting', 5000, 'CTD OBS to be restarting');
    const down = await ask(port, '/obs/whoami', { headers: { cookie: admin.cookie } });
    expect(down.status).toBe(502);
    expect(down.headers['retry-after']).toBe('5');
    expect(JSON.parse(down.body)).toMatchObject({ code: 'obs_unavailable', obs: { state: 'restarting' } });
    expect(await open(port, '/obs/ws', { cookie: admin.cookie, origin })).toMatchObject({ status: 502 });
    // Relay itself and the Studio never noticed.
    expect(JSON.parse((await ask(port, '/healthz')).body)).toMatchObject({ ok: true, studio: 'running' });
    await waitFor(() => obs.status().state === 'running' && obs.status().pid !== pid, 20_000, 'CTD OBS to run again');
    expect((await ask(port, '/obs/whoami', { headers: { cookie: admin.cookie } })).status).toBe(200);

    expect((await system('/stop')).status).toBe(200);
    expect(obs.status()).toMatchObject({ enabled: true, state: 'stopped', pid: null });
    const connections = await connectionsToChild(async () => {
      const stopped = await ask(port, '/obs/whoami', { headers: { cookie: admin.cookie } });
      expect(stopped.status).toBe(502);
      expect(JSON.parse(stopped.body)).toMatchObject({ code: 'obs_unavailable', obs: { state: 'stopped' } });
      expect(await open(port, '/obs/ws', { cookie: admin.cookie, origin })).toMatchObject({ status: 502 });
    });
    expect(connections).toBe(0);
    // Switched off again: 503 obs_disabled, as at the start.
    expect((await system('', admin, { enabled: false })).status).toBe(200);
    expect(JSON.parse((await ask(port, '/obs/whoami', { headers: { cookie: admin.cookie } })).body)).toMatchObject({ code: 'obs_disabled' });
  });
});
