// buildApp wiring of the external API: /api/v1 (bearer), /api/tokens, /dock, and the 404 split.

import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '../../../shared/api.js';
import { PROBLEM_TYPE } from '../api/http.js';
import { silentLog } from '../api/test-helpers.js';
import type { AppConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { createOrchestratorRegistry } from '../orchestrator/registry.js';
import { createPlatformRegistry } from '../platforms/registry.js';
import { createSecretBox } from '../security/secretbox.js';
import type { AppServices, Repos } from '../services.js';
import { buildApp } from './app.js';

let app: FastifyInstance;
let repos: Repos;
let bus: EventBus;

beforeAll(async () => {
  const secretBox = createSecretBox(crypto.randomBytes(32));
  repos = createRepos(openDatabase(':memory:'), secretBox);
  bus = new EventBus();
  const config = { tlsMode: 'off', version: '1.2.3', webPort: 8443, httpPort: 8080, trustProxy: false, rtmpPort: 1935 } as AppConfig;
  const services = {
    config,
    log: silentLog,
    bus,
    repos,
    secretBox,
    tls: { mode: 'off', status: () => ({ fingerprint256: null }) },
    chat: {
      recent: () => [],
      overlayToken: vi.fn(async () => 'T'.repeat(43)),
      rotateOverlayToken: vi.fn(),
      profileForOverlayToken: vi.fn(async () => null),
      attach: vi.fn(),
    },
    platforms: createPlatformRegistry(),
    media: { feeds: () => [], ingestKeys: async () => ({}), appName: 'live' },
    apps: { list: () => [], get: () => null },
    pairings: { list: () => [] },
    browser: {},
    pushes: {},
    appSettings: () => ({ publicBaseUrl: '', ingestHost: '', disconnectGraceSec: 15 }),
    publicBaseUrl: () => 'http://localhost:8443',
  } as unknown as AppServices;
  // The real per-profile registry over the in-memory DB (not started: no feeds, nothing live).
  services.orchestrators = createOrchestratorRegistry(services);
  app = await buildApp(services, null);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('buildApp + external API', () => {
  it('serves /api/v1 with bearer tokens and problem+json errors', async () => {
    const { secret } = repos.apiTokens.create({ name: 'it', scopes: ['status:read', 'chat:read'], createdBy: null });
    const me = await app.inject({ method: 'GET', url: '/api/v1/', headers: { authorization: `Bearer ${secret}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ name: 'ctd-multi-stream', version: '1.2.3', apiVersion: 1 });
    const status = await app.inject({ method: 'GET', url: '/api/v1/status', headers: { authorization: `Bearer ${secret}` } });
    expect(status.statusCode).toBe(200);
    bus.emit('notice', { level: 'info', message: 'hello' });
    const poll = await app.inject({ method: 'GET', url: '/api/v1/events/poll?after=00000000000000000000000000', headers: { authorization: `Bearer ${secret}` } });
    expect(poll.json()).toMatchObject({ reset: true });

    const denied = await app.inject({ method: 'GET', url: '/api/v1/status' });
    expect(denied.statusCode).toBe(401);
    expect(denied.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(denied.json()).toMatchObject({ type: PROBLEM_TYPE, code: 'unauthenticated' });
  });

  it('keeps the app 404 outside /api/v1 and problem+json inside it', async () => {
    const v1 = await app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(v1.statusCode).toBe(404);
    expect(v1.json()).toMatchObject({ code: 'not_found', type: PROBLEM_TYPE });
    const other = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(other.statusCode).toBe(404);
    expect(other.json()).toEqual({ error: 'Not found', code: 'not_found' });
  });

  it('serves the OBS dock and the admin token routes', async () => {
    const dock = await app.inject({ method: 'GET', url: '/dock' });
    expect(dock.statusCode).toBe(200);
    expect(dock.headers['content-security-policy']).toMatch(/script-src 'self'/);
    expect((await app.inject({ method: 'GET', url: '/api/tokens' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).statusCode).toBe(200);
  });

  it('registers Relay Pro\'s shell route with the session routes (docs/PLAN.md §9)', async () => {
    const out = await app.inject({ method: 'GET', url: '/api/pro/shell' });
    expect(out.statusCode).toBe(401);
    expect(out.json()).toEqual({ error: 'Not logged in', code: 'unauthenticated' });

    const user = repos.users.create({ username: 'shell-admin', passwordHash: 'x', role: 'admin' });
    const { token } = repos.authSessions.create(user.id, { ip: null, userAgent: null });
    const res = await app.inject({ method: 'GET', url: '/api/pro/shell', headers: { cookie: `${SESSION_COOKIE}=${token}` } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    // No Studio is bound to these services: Relay's own items only.
    expect(res.json()).toMatchObject({ brand: 'Relay Pro', user: { username: 'shell-admin', role: 'admin' }, studio: { enabled: false } });
    expect(res.json<{ nav: { id: string }[] }>().nav.map((item) => item.id)).toEqual(['dashboard', 'chat', 'destinations', 'accounts', 'assets', 'reports', 'settings', 'profile']);

    // And the live side of the header, from the real orchestrators and pairing service.
    expect((await app.inject({ method: 'GET', url: '/api/pro/status' })).statusCode).toBe(401);
    const status = await app.inject({ method: 'GET', url: '/api/pro/status', headers: { cookie: `${SESSION_COOKIE}=${token}` } });
    expect(status.statusCode).toBe(200);
    expect(status.headers['cache-control']).toBe('no-store');
    const body = status.json<{ profiles: { id: string; status: string }[]; pairings: unknown[] }>();
    expect(body.profiles[0]).toMatchObject({ id: 'default', status: 'offline', startedAt: null, testMode: false });
    expect(body.pairings).toEqual([]);
  });

  it('registers the profile, pairing and connected-app routes (login required)', async () => {
    for (const url of ['/api/profiles', '/api/pairings', '/api/apps', '/api/session?profile=default']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(401);
      expect(res.json<{ code: string }>().code, url).toBe('unauthenticated');
    }
  });
});
