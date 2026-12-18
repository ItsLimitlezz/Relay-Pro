// RELAY MAX, lane R2: /obs/ on Relay's real app (buildApp: its auth plugin, helmet,
// @fastify/websocket): signed out 401 / sign-in redirect, 503 while nothing is bound, and once R1's
// service is bound (createObs through startTestObs) a signed-in operator's request and WebSocket
// reach a stand-in CTD OBS Web with a header it verifies for audience ctd-obs.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { SESSION_COOKIE } from '../../../shared/api.js';
import type { Role } from '../../../shared/types.js';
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
import { IDENTITY_HEADER, OBS_AUDIENCE, verifyIdentity } from './identity.js';
import { bindObs } from './obs.js';
import { startTestObs, type TestObs } from './obs-test-helpers.js';

let app: FastifyInstance;
let services: AppServices;
let repos: Repos;
let url: string;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-obs-app-'));

beforeAll(async () => {
  const secretBox = createSecretBox(crypto.randomBytes(32));
  repos = createRepos(openDatabase(':memory:'), secretBox);
  const config = { tlsMode: 'off', version: '1.2.3', webPort: 8443, httpPort: 8080, trustProxy: false, rtmpPort: 1935, edition: 'max' } as AppConfig;
  services = {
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
  app = await buildApp(services, null);
  await app.listen({ host: '127.0.0.1', port: 0 });
  url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function login(role: Role): string {
  const user = repos.users.create({ username: role, passwordHash: 'x', role });
  const { token } = repos.authSessions.create(user.id, { ip: null, userAgent: null });
  return `${SESSION_COOKIE}=${token}`;
}

describe('/obs/ on Relay\'s app', () => {
  it('asks for a sign-in, answers 503 while CTD OBS is not there, and forwards with a verified identity once it is', async () => {
    expect((await app.inject({ method: 'GET', url: '/obs/api/x' })).statusCode).toBe(401);
    const page = await app.inject({ method: 'GET', url: '/obs/', headers: { accept: 'text/html' } });
    expect(page.statusCode).toBe(302);
    expect(page.headers.location).toBe('/login?next=%2Fobs%2F');

    const cookie = login('operator');
    const off = await app.inject({ method: 'GET', url: '/obs/api/x', headers: { cookie } });
    expect(off.statusCode).toBe(503);
    expect(off.json()).toMatchObject({ code: 'obs_disabled' });

    const secretFile = path.join(dir, 'obs-config', 'relay-identity.key');
    let child: TestObs | null = null;
    let got: ReturnType<typeof verifyIdentity> | null = null;
    const upstream = http.createServer((req, res) => {
      const secret = Buffer.from(fs.readFileSync(secretFile, 'utf8').trim(), 'hex');
      got = verifyIdentity(req.headers[IDENTITY_HEADER], { secret, audience: OBS_AUDIENCE, method: req.method ?? '', path: req.url ?? '' });
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('obs');
    });
    const wss = new WebSocketServer({ noServer: true });
    upstream.on('upgrade', (req, socket, head) => {
      const secret = Buffer.from(fs.readFileSync(secretFile, 'utf8').trim(), 'hex');
      const v = verifyIdentity(req.headers[IDENTITY_HEADER], { secret, audience: OBS_AUDIENCE, method: 'GET', path: req.url ?? '' });
      wss.handleUpgrade(req, socket, head, (ws) => ws.send('claims' in v ? `hi ${v.claims.role}` : 'refused'));
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    try {
      child = await startTestObs({ dataDir: dir, webPort: (upstream.address() as AddressInfo).port, users: () => repos.users.list() });
      expect(child.identityFile).toBe(secretFile);
      bindObs(services, child.obs);
      const res = await app.inject({ method: 'GET', url: '/obs/scenes?x=1', headers: { cookie, [IDENTITY_HEADER]: 'v1.forged.x' } });
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('obs');
      expect(got).toMatchObject({ claims: { aud: 'ctd-obs', name: 'operator', role: 'operator', m: 'GET', p: '/scenes?x=1' } });
      // A WebSocket through Relay's own @fastify/websocket and auth plugin.
      const ws = new WebSocket(`${url.replace('http', 'ws')}/obs/socket`, { headers: { cookie, origin: url } });
      const first = await new Promise<string>((resolve, reject) => {
        ws.once('message', (m) => resolve(String(m)));
        ws.once('error', reject);
      });
      expect(first).toBe('hi operator');
      ws.terminate();
      for (const c of wss.clients) c.terminate();
    } finally {
      await child?.obs.stop();
      upstream.closeAllConnections();
      await new Promise((r) => upstream.close(r));
    }
  });
});
